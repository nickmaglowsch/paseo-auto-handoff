import type { PluginServerContext } from "@getpaseo/plugin/server";
import { join } from "node:path";
import { canClearInPlace, assertFree, missingSections, prepareHandoffDir, readNote, recordedAfter, SECTIONS } from "./sections";
import { STATE_KEY, type HandoffSettings } from "../shared/contracts";

type Paseo = Parameters<Parameters<PluginServerContext["addHook"]>[1]>[1]["paseo"];
type Handle = ReturnType<Paseo["agents"]["ref"]>;

const TURN_TIMEOUT_MS = 15 * 60_000;
// Fast in-process guard. The durable guard is STATE_KEY in agent metadata, which survives reloads.
export const inFlight = new Set<string>();


function writerPrompt(path: string, subject: string) {
  return `You are handing off ${subject} to a fresh agent with zero context. Write a self-contained briefing to ${path} using exactly these markdown sections:

${SECTIONS.map((s) => `## ${s}`).join("\n")}

Be concrete: file paths, commands, branch names, decisions with their reasons, approaches that failed and why, and any child agents still working with what they owe. Keep the user's exact intent (investigate-only vs fix vs refactor). Skip tool output and chatter. Do nothing else: do not continue the task.`;
}

async function note(paseo: Paseo, agentId: string, status: "started" | "done" | "failed", text: string) {
  await paseo.agents
    .ref(agentId)
    .timeline.append({ type: "plugin", id: "auto-handoff", kind: "auto-handoff", version: 1, data: { status, text } })
    .catch((e: unknown) => console.error("[auto-handoff] timeline append failed", e));
}

// Throws on failure: without persisted state the durable guard is gone, so do not proceed.
const setState = (h: Handle, state: Record<string, string>) => h.setMetadata({ [STATE_KEY]: state });
const trySetState = (h: Handle, state: Record<string, string>) =>
  setState(h, state).catch((e: unknown) => console.error("[auto-handoff] setMetadata failed", e));

type Mark = { status?: string; lastUserMessageAt?: string | null };
// The source changed since `mark` if it is working or got a newer user message.
async function changedSince(h: Handle, mark: Mark) {
  await h.refresh();
  const cur = h.current();
  return !cur || cur.status !== "idle" || cur.lastUserMessageAt !== mark.lastUserMessageAt;
}


async function isBusy(h: Handle) {
  await h.refresh();
  return h.current()?.status === "running";
}

// Archive cascades through every descendant, so look at the whole tree. Throws on lookup failure (fail closed).
async function liveDescendants(paseo: Paseo, rootId: string) {
  const live: string[] = [];
  const queue = [rootId];
  for (let id = queue.shift(); id; id = queue.shift()) {
    // Children carry their parent in the "paseo.parent-agent-id" label (Paseo 0.19 protocol).
    let cursor: string | undefined;
    do {
      const res = await paseo.agents.list({
        filter: { labels: { [PARENT_LABEL]: id }, includeBackground: true },
        page: { limit: 200, ...(cursor ? { cursor } : {}) },
      });
      for (const { agent } of res.entries) {
        if (agent.status === "running" || agent.status === "initializing") live.push(agent.id);
        queue.push(agent.id);
      }
      cursor = res.pageInfo.hasMore ? (res.pageInfo.nextCursor ?? undefined) : undefined;
    } while (cursor);
  }
  return live;
}

const PREDECESSOR_LABEL = "paseo.auto-handoff.predecessor";
const PARENT_LABEL = "paseo.parent-agent-id";

// The successor's own label is the durable record of a transfer: it exists even if a metadata write failed.
async function findSuccessor(paseo: Paseo, agentId: string) {
  const res = await paseo.agents.list({
    filter: { labels: { [PREDECESSOR_LABEL]: agentId }, includeBackground: true, includeArchived: true },
    page: { limit: 1 },
  });
  return res.entries[0]?.agent.id;
}

export async function runHandoff(
  paseo: Paseo,
  agentId: string,
  s: HandoffSettings,
  reason: string,
  manual = false,
): Promise<string> {
  if (inFlight.has(agentId)) return "A handoff is already running for this agent.";
  inFlight.add(agentId);
  const old = paseo.agents.ref(agentId);
  let helper: Handle | undefined;
  let successorId: string | undefined;
  let cleared = ""; // note path once /clear has run: the old context is gone, never treat that as a plain failure
  try {
    await old.refresh();
    const snap = old.current();
    if (!snap || !old.cwd) throw new Error("agent not found or has no cwd");
    // Authoritative guard: hook payloads can be stale, persisted metadata is not.
    const prior = snap.metadata?.[STATE_KEY] as { phase?: string; successorId?: string; resumeAt?: string } | undefined;
    if (prior?.phase === "transferred") return `Already handed off to ${prior.successorId}.`;
    // "cleared" = handed off in place before; it may hand off again, but never on the turn that
    // reads the note, or a fresh context that starts over the threshold would loop.
    if (prior?.phase === "cleared") {
      if (!manual && (snap.lastUserMessageAt ?? "") === prior.resumeAt) return "Skipped: no new message since the last clear.";
    } else if (prior?.phase && !manual) return "Auto handoff is paused for this agent; run /handoff to retry.";
    if (snap.archivedAt) return "Agent is archived.";
    const existing = await findSuccessor(paseo, agentId);
    if (existing) {
      await trySetState(old, { phase: "transferred", successorId: existing });
      return `Already handed off to ${existing}.`;
    }
    // Resolve the successor before spending a writer turn.
    const sameModel = !s.successorProvider;
    const model = snap.model ?? old.runtimeInfo?.model ?? null;
    const inPlace = canClearInPlace({ provider: snap.provider, model, thinking: snap.thinkingOptionId ?? null }, s);
    // Paseo routes finish notifications and follow-ups by agent id, so a successor would be cut off
    // from the orchestrator holding this id, or from the children reporting to it. Auto retries next turn.
    // In place keeps the id, so neither applies.
    const risk = inPlace
      ? ""
      : snap.labels?.[PARENT_LABEL]
        ? "this is a subagent; its orchestrator keeps messaging the old agent"
        : await liveDescendants(paseo, agentId).then(
            (live) => (live.length ? `${live.length} child agent(s) still running will report to the old agent` : ""),
            () => "could not check for running child agents", // transient: skip, don't pause
          );
    if (risk && !manual) return `Skipped: ${risk}.`;
    if (snap.status !== "idle") throw new Error("agent is busy; try again when it is idle");

    const provider = s.successorProvider || (model ? `${snap.provider}/${model}` : "");
    if (!provider.includes("/")) throw new Error("cannot resolve provider/model for the successor; set Successor model");
    const sameFamily = provider.split("/")[0] === snap.provider;
    const thinking = s.successorThinking || (sameModel ? snap.thinkingOptionId : null);
    const config = {
      provider,
      ...(sameModel && snap.currentModeId ? { modeId: snap.currentModeId } : {}),
      ...(thinking ? { thinkingOptionId: thinking } : {}),
      // Keep per-agent provider settings (tool and network policy) when the provider family is unchanged.
      ...(sameFamily && snap.options ? { options: snap.options } : {}),
    };

    const startedAt = Date.now();
    const dir = await prepareHandoffDir(old.cwd);
    const path = join(dir, `${agentId}-${startedAt}.md`); // unique per attempt: a stale note can't pass
    await assertFree(path);
    await setState(old, { phase: "writing", path });
    await note(paseo, agentId, "started", `Handing off (${reason}). Writing ${path}.${risk ? ` Warning: ${risk}.` : ""}`);

    let mark: Mark;
    if (s.writer === "self") {
      await old.refresh();
      const prev = old.current()?.lastUserMessageAt;
      // Queue, never interrupt: if the user sends something first, the note is written after it.
      await old.send(writerPrompt(path, "your current task"), { activeTurnBehavior: "queue" });
      // Baseline = our prompt's own time. send() resolves before the snapshot shows it, so reading the
      // snapshot right away could return the message before ours and reject our own note as "new work".
      // Any user message after ours is newer than the note and fails changedSince.
      // ponytail: if a turn starts in the ms between the idle check and send(), the first new message is
      // that turn's, and the check rejects our own note. Fails safe (pauses, /handoff retries).
      mark = { lastUserMessageAt: await recordedAfter(() => old.refresh().then(() => old.current()?.lastUserMessageAt), prev) };
      const res = await old.waitForFinish(TURN_TIMEOUT_MS);
      if (res.status !== "idle") throw new Error(`writer turn ended with status ${res.status}`);
    } else {
      mark = { lastUserMessageAt: snap.lastUserMessageAt };
      // A different model cannot see this agent's history, so pass the recent timeline.
      const page = await old.timeline.refetch({ direction: "tail", limit: 400 });
      // ponytail: crude char cap on the newest history; summarize in chunks if notes come out thin.
      const history = JSON.stringify(page.entries).slice(-300_000);
      const prompt = `${writerPrompt(path, "another agent's task")}\n\nThe other agent's recent history (JSON, oldest first):\n${history}`;
      const opts = { config: { provider: s.writer }, prompt, title: `[Handoff writer] ${snap.title ?? agentId}`, background: true };
      helper = old.workspaceId
        ? await paseo.workspaces.ref(old.workspaceId).agents.create(opts)
        : await paseo.agents.create({ ...opts, cwd: old.cwd });
      const res = await helper.waitForFinish(TURN_TIMEOUT_MS);
      if (res.status !== "idle") throw new Error(`writer agent ended with status ${res.status}`);
    }

    const body = await readNote(old.cwd, path, startedAt);
    const missing = body ? missingSections(body) : SECTIONS;
    if (missing.length) throw new Error(`handoff note at ${path} is missing or has empty sections: ${missing.join(", ")}`);
    // Anything the user sent after the note was written is not in it: start over rather than lose it.
    if (await changedSince(old, mark)) throw new Error("agent got new work while the note was written; note is stale");

    if (inPlace) {
      const sessionOf = () => old.current()?.persistence?.sessionId ?? old.runtimeInfo?.sessionId ?? null;
      const before = sessionOf();
      await setState(old, { phase: "clearing", path });
      // Last freshness check right before /clear: anything the user sent after the note is not in it.
      if (await changedSince(old, mark)) throw new Error("agent got new work while the note was written; note is stale");
      // Queue, never interrupt, so a user turn that slips in still finishes. Wait for /clear to end:
      // a prompt queued right behind it gets dropped.
      // ponytail: a user message landing in the ms between the check and this send runs, then is cleared
      // with the rest; its turn stays on screen. A conditional send in the SDK would close it.
      cleared = path; // from here the context may be gone: never let the catch drop the note path
      const res = await old.run("/clear", { activeTurnBehavior: "queue" });
      if (res.status !== "idle") throw new Error(`/clear ended with status ${res.status}`);
      await old.refresh();
      const after = sessionOf();
      // No new session means the context is intact: fail (pauses auto handoff) rather than guess.
      if (!after || after === before) {
        cleared = ""; // context intact: a plain failure, which pauses auto handoff
        throw new Error("/clear did not start a new session; the context is unchanged");
      }
      const used = snap.lastUsage?.contextWindowUsedTokens;
      const at = used ? ` at ${Math.round(used / 1000)}k tokens` : "";
      await note(paseo, agentId, "done", `Context cleared${at}. Everything above stays here to read; the model no longer sees it and continues from ${path}.`);
      const beforeResume = old.current()?.lastUserMessageAt;
      await old.send(`Your context was just cleared to save tokens. Read ${path} first: it is your full briefing, written by you before the clear. Then check the real state (git status, git diff, git log -5) before you act, since the note can lag behind the code. Continue from "Next steps".`, { activeTurnBehavior: "queue" });
      // resumeAt is the resume prompt's own time, read the same way as the writer baseline above.
      // ponytail: if a user turn starts before the resume prompt, resumeAt is that turn's and the guard
      // lets the resume turn trigger once more. Only matters when a fresh context already exceeds the
      // threshold; bind to the resume's messageId if that ever loops.
      const resumeAt = await recordedAfter(() => old.refresh().then(() => old.current()?.lastUserMessageAt), beforeResume).catch(
        () => old.current()?.lastUserMessageAt ?? "",
      );
      await trySetState(old, { phase: "cleared", path, sessionId: after, resumeAt });
      return `Handed off in place (session ${before} -> ${after}). Note: ${path}.`;
    }

    const prompt = `You are continuing work another agent started. Read ${path} first: it is your full briefing. Then check the real state (git status, git diff, git log -5) before you act, since the note can lag behind the code. Continue from "Next steps".`;
    const title = `${(snap.title ?? "Agent").replace(/ \(cont\.\)$/, "")} (cont.)`;
    if (await findSuccessor(paseo, agentId)) throw new Error("a successor appeared while the note was written");
    const create = { config, prompt, title, labels: { [PREDECESSOR_LABEL]: agentId }, idempotencyKey: `auto-handoff:${agentId}:${startedAt}` }; // per attempt; the label blocks duplicates across attempts
    const next = old.workspaceId
      ? await paseo.workspaces.ref(old.workspaceId).agents.create(create)
      : await paseo.agents.create({ ...create, cwd: old.cwd });
    successorId = next.id;
    // From here on the transfer happened: never mark failed, never create a second successor.
    await trySetState(old, { phase: "transferred", path, successorId });
    let msg = `Handed off to ${next.id} (${provider}). Note: ${path}.`;
    if (s.archiveOld) {
      const blocker = await (async () => {
        if (await changedSince(old, mark)) return "this agent started new work";
        const live = await liveDescendants(paseo, agentId);
        return live.length ? `${live.length} descendant agent(s) still running (archiving would stop them)` : null;
      })().catch((e: unknown) => `could not check descendants (${e instanceof Error ? e.message : e})`);
      if (!blocker) {
        await note(paseo, agentId, "done", `${msg} Archiving this agent.`);
        // ponytail: last recheck right before archive; a prompt landing in the few ms between the two
        // calls is not covered. A conditional archive in the SDK would close it.
        if (!(await changedSince(old, mark).catch(() => true))) {
          await old.archive().catch((e: unknown) => console.error("[auto-handoff] archive failed", e));
          return msg;
        }
        msg += " Not archived: this agent started new work.";
        await note(paseo, agentId, "done", msg);
        return msg;
      }
      msg += ` Not archived: ${blocker}.`;
    }
    await note(paseo, agentId, "done", msg);
    return msg;
  } catch (e) {
    const msg = `Handoff failed: ${e instanceof Error ? e.message : String(e)}`;
    console.error("[auto-handoff]", agentId, msg);
    if (cleared) {
      // The context is already gone, so a retry would write a note from nothing. Stay eligible and tell the user.
      await trySetState(old, { phase: "cleared", path: cleared, resumeAt: "" });
      await note(paseo, agentId, "failed", `${msg}. The context may already be cleared: if the agent lost it, ask it to read ${cleared}.`);
      return msg;
    }
    if (successorId) {
      await note(paseo, agentId, "done", `Handed off to ${successorId}, but finishing up failed: ${msg}`);
      return msg;
    }
    // "failed" stops auto-retries; /handoff clears it.
    await trySetState(old, { phase: "failed", error: msg });
    await note(paseo, agentId, "failed", `${msg} Auto-handoff is paused for this agent; run /handoff to retry.`);
    return msg;
  } finally {
    if (helper) await helper.archive().catch(() => {});
    inFlight.delete(agentId);
  }
}

import type { PluginServerContext } from "@getpaseo/plugin/server";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { STATE_KEY, type HandoffSettings } from "../shared/contracts";

type Paseo = Parameters<Parameters<PluginServerContext["addHook"]>[1]>[1]["paseo"];
type Handle = ReturnType<Paseo["agents"]["ref"]>;

const TURN_TIMEOUT_MS = 15 * 60_000;
// Fast in-process guard. The durable guard is STATE_KEY in agent metadata, which survives reloads.
export const inFlight = new Set<string>();

const SECTIONS = ["Task", "Context", "Relevant files", "Current state", "What was tried", "Decisions", "Next steps", "Acceptance criteria", "Constraints"];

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

const setState = (h: Handle, state: Record<string, string> | null) =>
  h.setMetadata({ [STATE_KEY]: state }).catch((e: unknown) => console.error("[auto-handoff] setMetadata failed", e));

async function isBusy(h: Handle) {
  await h.refresh();
  return h.current()?.status === "running";
}

async function liveChildren(paseo: Paseo, parentId: string) {
  // Children carry their parent in the "paseo.parent-agent-id" label (Paseo 0.19 protocol).
  const res = await paseo.agents.list({
    filter: { labels: { "paseo.parent-agent-id": parentId }, statuses: ["running"], includeBackground: true },
  });
  return res.entries;
}

export async function runHandoff(paseo: Paseo, agentId: string, s: HandoffSettings, reason: string): Promise<string> {
  if (inFlight.has(agentId)) return "A handoff is already running for this agent.";
  inFlight.add(agentId);
  const old = paseo.agents.ref(agentId);
  let helper: Handle | undefined;
  try {
    await old.refresh();
    const snap = old.current();
    if (!snap || !old.cwd) throw new Error("agent not found or has no cwd");
    if (snap.status === "running") throw new Error("agent is busy; try again when it is idle");

    // Resolve the successor before spending a writer turn.
    const sameModel = !s.successorProvider;
    const model = snap.model ?? old.runtimeInfo?.model ?? null;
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
    const dir = join(old.cwd, ".handoff");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, ".gitignore"), "*\n");
    const path = join(dir, `${agentId}-${startedAt}.md`); // unique per attempt: a stale note can't pass
    await setState(old, { phase: "writing", path });
    await note(paseo, agentId, "started", `Handing off (${reason}). Writing ${path}.`);

    if (s.writer === "self") {
      if (await isBusy(old)) throw new Error("agent started new work; handoff skipped");
      await old.send(writerPrompt(path, "your current task"));
      const res = await old.waitForFinish(TURN_TIMEOUT_MS);
      if (res.status !== "idle") throw new Error(`writer turn ended with status ${res.status}`);
    } else {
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

    const info = await stat(path).catch(() => null);
    const body = info ? await readFile(path, "utf8") : "";
    if (!info?.isFile() || info.mtimeMs < startedAt || body.length < 200 || !body.includes("## Next steps")) {
      throw new Error(`handoff note missing or incomplete at ${path}`);
    }

    const prompt = `You are continuing work another agent started. Read ${path} first: it is your full briefing. Then check the real state (git status, git diff, git log -5) before you act, since the note can lag behind the code. Continue from "Next steps".`;
    const title = `${(snap.title ?? "Agent").replace(/ \(cont\.\)$/, "")} (cont.)`;
    const next = old.workspaceId
      ? await paseo.workspaces.ref(old.workspaceId).agents.create({ config, prompt, title })
      : await paseo.agents.create({ config, prompt, title, cwd: old.cwd });
    // Record the successor before anything else can fail, so nothing ever creates a second one.
    await setState(old, { phase: "transferred", path, successorId: next.id });
    let msg = `Handed off to ${next.id} (${provider}). Note: ${path}.`;

    if (s.archiveOld) {
      const children = await liveChildren(paseo, agentId).catch(() => []);
      if (await isBusy(old)) msg += " Not archived: this agent started new work.";
      else if (children.length) msg += ` Not archived: ${children.length} child agent(s) still running (archiving would stop them).`;
      else {
        await note(paseo, agentId, "done", `${msg} Archiving this agent.`);
        await old.archive().catch((e: unknown) => console.error("[auto-handoff] archive failed", e));
        return msg;
      }
    }
    await note(paseo, agentId, "done", msg);
    return msg;
  } catch (e) {
    const msg = `Handoff failed: ${e instanceof Error ? e.message : String(e)}`;
    console.error("[auto-handoff]", agentId, msg);
    // "failed" stops auto-retries; /handoff clears it.
    await setState(old, { phase: "failed", error: msg });
    await note(paseo, agentId, "failed", `${msg} Auto-handoff is paused for this agent; run /handoff to retry.`);
    return msg;
  } finally {
    if (helper) await helper.archive().catch(() => {});
    inFlight.delete(agentId);
  }
}

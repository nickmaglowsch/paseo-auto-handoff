import type { PluginServerContext } from "@getpaseo/plugin/server";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { HandoffSettings } from "../shared/contracts";

type Paseo = Parameters<Parameters<PluginServerContext["addHook"]>[1]>[1]["paseo"];

const TURN_TIMEOUT_MS = 15 * 60_000;
// ponytail: in-memory guard, lost on plugin reload; fine since a reload mid-handoff is rare.
export const inFlight = new Set<string>();

const TEMPLATE = `## Task
## Context
## Relevant files
## Current state
## What was tried
## Decisions
## Next steps
## Acceptance criteria
## Constraints`;

function writerPrompt(path: string, subject: string) {
  return `You are handing off ${subject} to a fresh agent with zero context. Write a self-contained briefing to ${path} using exactly these sections:

${TEMPLATE}

Be concrete: file paths, commands, branch names, decisions with their reasons, and approaches that failed and why. Keep the user's exact intent (investigate-only vs fix vs refactor). Skip tool output and chatter. Do nothing else: do not continue the task.`;
}

async function note(paseo: Paseo, agentId: string, status: "started" | "done" | "failed", text: string) {
  await paseo.agents
    .ref(agentId)
    .timeline.append({ type: "plugin", id: "auto-handoff", kind: "auto-handoff", version: 1, data: { status, text } })
    .catch((e: unknown) => console.error("[auto-handoff] timeline append failed", e));
}

export async function runHandoff(paseo: Paseo, agentId: string, s: HandoffSettings, reason: string): Promise<string> {
  if (inFlight.has(agentId)) return "A handoff is already running for this agent.";
  inFlight.add(agentId);
  try {
    const old = paseo.agents.ref(agentId);
    await old.refresh();
    const snap = old.current();
    if (!snap || !old.cwd) throw new Error("agent not found or has no cwd");
    const cwd = old.cwd;

    const dir = join(cwd, ".handoff");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, ".gitignore"), "*\n");
    const path = join(dir, `${agentId}.md`);
    await note(paseo, agentId, "started", `Handing off (${reason}). Writing ${path}.`);

    if (s.writer === "self") {
      await old.send(writerPrompt(path, "your current task"));
      const res = await old.waitForFinish(TURN_TIMEOUT_MS);
      if (res.status !== "idle") throw new Error(`writer turn ended with status ${res.status}`);
    } else {
      // A different model cannot see this agent's history, so pass the recent timeline.
      const page = await old.timeline.refetch({ direction: "tail", limit: 400 });
      // ponytail: crude char cap; raise or summarize in chunks if notes come out thin.
      const history = JSON.stringify(page.entries).slice(-300_000);
      const prompt = `${writerPrompt(path, "another agent's task")}\n\nThe other agent's recent history (JSON, oldest first):\n${history}`;
      const opts = { config: { provider: s.writer }, prompt, title: `[Handoff writer] ${snap.title ?? agentId}`, background: true };
      const helper = old.workspaceId
        ? await paseo.workspaces.ref(old.workspaceId).agents.create(opts)
        : await paseo.agents.create({ ...opts, cwd });
      const res = await helper.waitForFinish(TURN_TIMEOUT_MS);
      await helper.archive().catch(() => {});
      if (res.status !== "idle") throw new Error(`writer agent ended with status ${res.status}`);
    }

    const size = await stat(path).then((f) => f.size).catch(() => 0);
    if (size < 200) throw new Error(`handoff note missing or too short at ${path}`);

    const sameModel = !s.successorProvider;
    const provider = s.successorProvider || (snap.model ? `${snap.provider}/${snap.model}` : snap.provider);
    const config = {
      provider,
      ...(sameModel && snap.currentModeId ? { modeId: snap.currentModeId } : {}),
      ...((s.successorThinking || (sameModel && snap.thinkingOptionId))
        ? { thinkingOptionId: s.successorThinking || snap.thinkingOptionId! }
        : {}),
    };
    const prompt = `You are continuing work another agent started. Read ${path} first: it is your full briefing. Then check the real state (git status, git diff, git log -5) before you act, since the note can lag behind the code. Continue from "Next steps".`;
    const title = `${(snap.title ?? "Agent").replace(/ \(cont\.\)$/, "")} (cont.)`;
    const next = old.workspaceId
      ? await paseo.workspaces.ref(old.workspaceId).agents.create({ config, prompt, title })
      : await paseo.agents.create({ config, prompt, title, cwd });

    const msg = `Handed off to ${next.id} (${provider}). Note: ${path}.`;
    await note(paseo, agentId, "done", msg + (s.archiveOld ? " Archiving this agent." : ""));
    // Archiving cascades to this agent's child agents.
    if (s.archiveOld) await old.archive();
    return msg;
  } catch (e) {
    const msg = `Handoff failed: ${e instanceof Error ? e.message : String(e)}`;
    console.error("[auto-handoff]", agentId, msg);
    await note(paseo, agentId, "failed", msg);
    return msg;
  } finally {
    inFlight.delete(agentId);
  }
}

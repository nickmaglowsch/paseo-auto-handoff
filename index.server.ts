import type { PluginServerContext } from "@getpaseo/plugin/server";
import { inFlight, runHandoff } from "./server/handoff";
import { DISABLED_KEY, STATE_KEY, handoffNowRpc, setAgentEnabledRpc, settingsDoc } from "./shared/contracts";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(settingsDoc);
  const read = async () => {
    const cur = await settings.read();
    if (cur.status !== "ready") throw new Error("auto-handoff settings are invalid");
    return cur.values;
  };

  server.addHook("agent.turn.after", async ({ agent, outcome }, { paseo }) => {
    if (outcome.kind !== "completed" || agent.background) return;
    // Any recorded state (writing, transferred, failed) means this agent is not auto-eligible.
    if (agent.metadata[DISABLED_KEY] === true || agent.metadata[STATE_KEY] || inFlight.has(agent.id)) return;
    const s = await read();
    if (!s.enabled) return;
    const ref = paseo.agents.ref(agent.id);
    await ref.refresh();
    const used = ref.lastUsage?.contextWindowUsedTokens ?? 0;
    if (used < s.thresholdTokens) return;
    // Detached: the hook has a 30s budget and a handoff takes minutes.
    void runHandoff(paseo, agent.id, s, `context ${Math.round(used / 1000)}k >= ${Math.round(s.thresholdTokens / 1000)}k`);
  });

  server.handle(handoffNowRpc, async ({ agentId }, { paseo }) => {
    const s = await read();
    const ref = paseo.agents.ref(agentId);
    await ref.refresh();
    const state = ref.current()?.metadata?.[STATE_KEY] as { phase?: string } | undefined;
    if (state?.phase === "transferred") return { message: "Already handed off." };
    if (state?.phase === "writing" && inFlight.has(agentId)) return { message: "A handoff is already running." };
    void runHandoff(paseo, agentId, s, "manual");
    return { message: "Handoff started. Watch this agent's timeline." };
  });

  server.handle(setAgentEnabledRpc, async ({ agentId, enabled }, { paseo }) => {
    await paseo.agents.ref(agentId).setMetadata({ [DISABLED_KEY]: enabled ? null : true });
    return { message: `Auto-handoff ${enabled ? "enabled" : "disabled"} for this agent.` };
  });

  return () => {};
}

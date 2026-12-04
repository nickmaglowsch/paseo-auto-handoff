import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const settingsDoc = defineSettings({
  id: "auto-handoff",
  scope: "host",
  version: 1,
  schema: z.object({
    enabled: z.boolean().default(false), // opt in: turning it on hands off every running agent over the threshold
    // Hand off once the last turn's context passes this many tokens.
    thresholdTokens: z.number().int().positive().default(200_000),
    // "self": the agent writes its own note (cache is warm, knows the why).
    // Otherwise a `provider/model` string, e.g. "claude/claude-sonnet-5-5".
    writer: z.string().default("self"),
    // Empty = same provider/model/mode/thinking as the old agent.
    successorProvider: z.string().default(""),
    successorThinking: z.string().default(""),
    archiveOld: z.boolean().default(true),
  }),
});

export type HandoffSettings = z.output<typeof settingsDoc.schema>;

export const handoffNowRpc = defineRpc({
  name: "handoff.now",
  input: z.object({ agentId: z.string() }),
  output: z.object({ message: z.string() }),
});

export const setAgentEnabledRpc = defineRpc({
  name: "handoff.setAgentEnabled",
  input: z.object({ agentId: z.string(), enabled: z.boolean() }),
  output: z.object({ message: z.string() }),
});

export const DISABLED_KEY = "autoHandoff.disabled";
export const STATE_KEY = "autoHandoff.state";

export const timelineSchema = z.object({
  status: z.enum(["started", "done", "failed"]),
  text: z.string(),
});

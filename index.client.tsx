import type { PluginClientContext, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Text } from "react-native";
import type { z } from "zod";
import { SettingsScreen } from "./client/settings";
import { handoffNowRpc, setAgentEnabledRpc, timelineSchema } from "./shared/contracts";

function HandoffRow({ item, theme }: PluginTimelineItemProps<z.output<typeof timelineSchema>>) {
  const icon = { started: "⇢", done: "✓", failed: "✗" }[item.data.status];
  return <Text style={{ color: theme.colors.foregroundMuted }}>{`${icon} Auto-handoff: ${item.data.text}`}</Text>;
}

export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({ id: "auto-handoff", title: "Auto handoff", icon: "ArrowRightLeft", Component: SettingsScreen });
  client.addTimelineRenderer({ kind: "auto-handoff", version: 1, schema: timelineSchema, Component: HandoffRow });
  client.addSlashCommand({
    name: "handoff",
    description: "Hand off now, or turn auto-handoff off/on for this agent",
    argumentHint: "[off|on]",
    context: "agent",
    async onSubmit({ rpc, agent, args }) {
      const arg = args.trim().toLowerCase();
      if (arg === "off" || arg === "on") await rpc(setAgentEnabledRpc, { agentId: agent.id, enabled: arg === "on" });
      else await rpc(handoffNowRpc, { agentId: agent.id });
    },
  });
  return () => {};
}

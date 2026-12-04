import { type PluginSurfaceProps, useSettings } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsInput, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text } from "react-native";
import { type HandoffSettings, settingsDoc } from "../shared/contracts";

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const st = useSettings(settingsDoc);
  if (st.status !== "ready") {
    return <Text style={{ color: theme.colors.foregroundMuted }}>{st.status === "loading" ? "Loading…" : String(st.error)}</Text>;
  }
  const v = st.values;
  const save = (patch: Partial<HandoffSettings>) => void st.save({ ...v, ...patch }, st.revision);
  const text = (key: "writer" | "successorProvider" | "successorThinking") => (t: string) => save({ [key]: t.trim() });

  return (
    <SettingsSection title="Auto handoff">
      <SettingsCard>
        <SettingsSwitch label="Enabled" value={v.enabled} onValueChange={(enabled) => save({ enabled })} />
        <SettingsInput label="Context threshold (tokens)" hint="Hand off after a turn that ends above this."
            initialValue={String(v.thresholdTokens)}
            onChangeText={(t) => {
              const n = Number.parseInt(t, 10);
              if (n > 0) save({ thresholdTokens: n });
            }}
          />
        <SettingsInput label="Note writer" hint='"self" (cheapest, warm cache) or provider/model, e.g. claude/claude-sonnet-5-5' initialValue={v.writer} onChangeText={text("writer")} />
        <SettingsInput label="Successor model" hint="provider/model. Empty keeps the old agent's model and mode." initialValue={v.successorProvider} placeholder="same as old agent" onChangeText={text("successorProvider")} />
        <SettingsInput label="Successor thinking" hint="Thinking option id, e.g. xhigh. Empty keeps the old one." initialValue={v.successorThinking} placeholder="same as old agent" onChangeText={text("successorThinking")} />
        <SettingsSwitch label="Archive old agent" hint="Archiving also archives its child agents." value={v.archiveOld} onValueChange={(archiveOld) => save({ archiveOld })} />
        {st.saveError ? <Text style={{ color: theme.colors.foregroundMuted }}>{String(st.saveError)}</Text> : null}
      </SettingsCard>
    </SettingsSection>
  );
}

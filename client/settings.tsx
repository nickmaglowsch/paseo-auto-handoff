import { type PluginSurfaceProps, useSettings } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsInput, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text } from "react-native";
import { type HandoffSettings, settingsDoc } from "../shared/contracts";

type Draft = Partial<Record<"thresholdTokens" | "writer" | "successorProvider" | "successorThinking", string>>;
const MODEL = /^[a-z0-9_-]+\/\S+$/i;

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const st = useSettings(settingsDoc);
  const [draft, setDraft] = useState<Draft>({});
  const [error, setError] = useState("");
  if (st.status !== "ready") {
    return <Text style={{ color: theme.colors.foregroundMuted }}>{st.status === "loading" ? "Loading…" : String(st.error)}</Text>;
  }
  const v = st.values;
  // Switches save at once; text fields wait for Save so half-typed values never go live.
  // Switches save only their own key and leave text drafts alone.
  const save = (patch: Partial<HandoffSettings>) => st.save({ ...v, ...patch }, st.revision);
  const edit = (key: keyof Draft) => (t: string) => setDraft((d) => ({ ...d, [key]: t.trim() }));

  const saveText = () => {
    const threshold = draft.thresholdTokens === undefined ? v.thresholdTokens : Number(draft.thresholdTokens);
    const writer = draft.writer ?? v.writer;
    const successorProvider = draft.successorProvider ?? v.successorProvider;
    if (!Number.isInteger(threshold) || threshold < 10_000) return setError("Threshold must be a whole number of at least 10000.");
    if (writer !== "self" && !MODEL.test(writer)) return setError('Writer must be "self" or provider/model.');
    if (successorProvider && !MODEL.test(successorProvider)) return setError("Successor model must be provider/model or empty.");
    setError("");
    const sent = draft;
    void save({ thresholdTokens: threshold, writer, successorProvider, successorThinking: draft.successorThinking ?? v.successorThinking }).then((ok) => {
      // Clear only what was saved; keep anything typed while the save was in flight.
      if (ok) setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k, val]) => sent[k as keyof Draft] !== val)));
    });
  };
  const muted = { color: theme.colors.foregroundMuted };

  return (
    <SettingsSection title="Auto handoff">
      <SettingsCard>
        <SettingsSwitch label="Enabled" value={v.enabled} onValueChange={(enabled) => void save({ enabled })} />
        <SettingsInput label="Context threshold (tokens)" hint="Hand off after a turn that ends above this." initialValue={String(v.thresholdTokens)} onChangeText={edit("thresholdTokens")} />
        <SettingsInput label="Note writer" hint='"self" (cheapest, warm cache) or provider/model, e.g. claude/claude-sonnet-5-5' initialValue={v.writer} onChangeText={edit("writer")} />
        <SettingsInput label="Successor model" hint="provider/model. Empty keeps the old agent's model and mode." initialValue={v.successorProvider} placeholder="same as old agent" onChangeText={edit("successorProvider")} />
        <SettingsInput label="Successor thinking" hint="Thinking option id, e.g. xhigh. Empty keeps the old one." initialValue={v.successorThinking} placeholder="same as old agent" onChangeText={edit("successorThinking")} />
        <SettingsAction label="Apply text fields" actionLabel={st.saving ? "Saving…" : "Save"} disabled={st.saving || Object.keys(draft).length === 0} onPress={saveText} />
        <SettingsSwitch label="Archive old agent (skipped while its child agents run)" value={v.archiveOld} onValueChange={(archiveOld) => void save({ archiveOld })} />
        {error || st.saveError ? <Text style={muted}>{error || String(st.saveError)}</Text> : null}
      </SettingsCard>
    </SettingsSection>
  );
}

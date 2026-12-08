import { type PluginSurfaceProps, usePaseo, useSettings } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsInput, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text } from "react-native";
import { type HandoffSettings, settingsDoc } from "../shared/contracts";

type Option = { label: string; value: string };
type Model = { value: string; label: string; thinking: Option[] };

// Models from the providers configured in Paseo, as "provider/model".
function useModels() {
  const paseo = usePaseo();
  return useQuery({
    queryKey: ["auto-handoff", "models"],
    queryFn: async (): Promise<Model[]> => {
      const snap = await paseo.providers.snapshot();
      return snap.entries
        .filter((p) => p.enabled !== false && p.models?.length)
        .flatMap((p) =>
          (p.models ?? [])
            .filter((m) => m.isSelectable !== false && !m.legacy)
            .map((m) => ({
              value: `${p.provider}/${m.id}`,
              label: `${p.label ?? p.provider} · ${m.label}`,
              thinking: (m.thinkingOptions ?? []).map((t) => ({ value: t.id, label: t.label })),
            })),
        );
    },
    staleTime: 60_000,
  });
}

// Keep a saved value selectable even if its provider is gone, so the select never shows blank.
const withCurrent = (opts: Option[], value: string) =>
  !value || opts.some((o) => o.value === value) ? opts : [...opts, { label: `${value} (not available)`, value }];

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const st = useSettings(settingsDoc);
  const models = useModels();
  const [threshold, setThreshold] = useState<string>();
  const [error, setError] = useState("");
  const muted = { color: theme.colors.foregroundMuted };
  if (st.status !== "ready") {
    return <Text style={muted}>{st.status === "loading" ? "Loading…" : String(st.error)}</Text>;
  }
  const v = st.values;
  const save = (patch: Partial<HandoffSettings>) => st.save({ ...v, ...patch }, st.revision);

  const list = models.data ?? [];
  const modelOpts = list.map(({ value, label }) => ({ value, label }));
  const writerOpts = withCurrent([{ label: "The agent itself (cheapest, warm cache)", value: "self" }, ...modelOpts], v.writer);
  const successorOpts = withCurrent([{ label: "Same as old agent", value: "" }, ...modelOpts], v.successorProvider);
  // Thinking options for the chosen successor model; for "same as old agent", every distinct option.
  const chosen = list.find((m) => m.value === v.successorProvider);
  const thinkingPool = chosen ? chosen.thinking : list.flatMap((m) => m.thinking);
  const thinkingOpts = withCurrent(
    [{ label: "Same as old agent / model default", value: "" }, ...thinkingPool.filter((o, i, a) => a.findIndex((x) => x.value === o.value) === i)],
    v.successorThinking,
  );

  const saveThreshold = () => {
    const n = Number(threshold);
    if (!Number.isInteger(n) || n < 10_000) return setError("Threshold must be a whole number of at least 10000.");
    setError("");
    void save({ thresholdTokens: n }).then((ok) => ok && setThreshold((t) => (t === threshold ? undefined : t)));
  };

  return (
    <SettingsSection title="Auto handoff">
      <SettingsCard>
        <SettingsSwitch label="Enabled" value={v.enabled} onValueChange={(enabled) => void save({ enabled })} />
        <SettingsInput label="Context threshold (tokens)" hint="Hand off after a turn that ends above this." initialValue={String(v.thresholdTokens)} onChangeText={(t) => setThreshold(t.trim())} />
        <SettingsAction label="Apply threshold" actionLabel={st.saving ? "Saving…" : "Save"} disabled={st.saving || threshold === undefined} onPress={saveThreshold} />
        <SettingsSelect label="Note writer" value={v.writer} options={writerOpts} onValueChange={(writer) => void save({ writer })} />
        <SettingsSelect
          label="Successor model"
          hint="Same as old agent hands Claude agents off in place, in the same tab. Another model starts a new agent."
          value={v.successorProvider}
          options={successorOpts}
          // A thinking option belongs to a model, so reset it when the model changes.
          onValueChange={(successorProvider) => void save({ successorProvider, successorThinking: "" })}
        />
        <SettingsSelect label="Successor thinking" value={v.successorThinking} options={thinkingOpts} onValueChange={(successorThinking) => void save({ successorThinking })} />
        <SettingsSwitch label="Archive old agent (new-agent handoffs; skipped while its child agents run)" value={v.archiveOld} onValueChange={(archiveOld) => void save({ archiveOld })} />
        {models.isError ? <Text style={muted}>Could not load models: {String(models.error)}</Text> : null}
        {error || st.saveError ? <Text style={muted}>{error || String(st.saveError)}</Text> : null}
      </SettingsCard>
    </SettingsSection>
  );
}

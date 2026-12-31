import { useState } from "react";
import { useSettings, useTranslation, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Loading,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import type { ForkStrategy, SideMode, SidePlacement } from "../shared/contracts";
import {
  DEFAULT_SIDE_WORK_SETTINGS,
  sideWorkSettingsDefinition,
  type SideWorkSettings,
} from "../shared/settings";
import { sideWorkMessages } from "./i18n";

export function SideWorkSettingsScreen({ onPlacement }: PluginSurfaceProps & { onPlacement?: (placement: SidePlacement) => void }) {
  const settings = useSettings(sideWorkSettingsDefinition);
  const { t } = useTranslation(sideWorkMessages);
  const toast = useToast();
  const [charsError, setCharsError] = useState<string | null>(null);
  const [entriesError, setEntriesError] = useState<string | null>(null);

  if (settings.status === "loading") {
    return <Loading />;
  }

  const values: SideWorkSettings =
    settings.status === "ready"
      ? { ...DEFAULT_SIDE_WORK_SETTINGS, ...settings.values }
      : { ...DEFAULT_SIDE_WORK_SETTINGS };
  const revision = settings.status === "ready" || settings.status === "invalid" ? settings.revision : "";

  const update = async (patch: Partial<SideWorkSettings>) => {
    if (!revision) return;
    const ok = await settings.save({ ...values, ...patch }, revision);
    if (ok) {
      if (patch.defaultPlacement) onPlacement?.(patch.defaultPlacement);
      toast.show(t("settings.savedToast"), { variant: "success" });
    } else if (settings.saveError) {
      toast.error(settings.saveError);
    }
  };

  const handleNumericChange = (
    raw: string,
    min: number,
    max: number,
    field: "maxContextChars" | "maxTimelineEntries",
    setError: (msg: string | null) => void,
  ) => {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
      setError(t("settings.invalidNumberError", { min, max }));
      return;
    }
    setError(null);
    void update({ [field]: parsed });
  };

  const handleReset = async () => {
    const ok = await settings.reset();
    if (ok) {
      setCharsError(null);
      setEntriesError(null);
      onPlacement?.(DEFAULT_SIDE_WORK_SETTINGS.defaultPlacement);
      toast.show(t("settings.resetToast"), { variant: "info" });
    }
  };

  return (
    <ScrollView>
      <SettingsSection title={t("settings.sectionBehavior")}>
        <SettingsCard>
          <SettingsSelect<SideMode>
            label={t("settings.defaultModeLabel")}
            hint={t("settings.defaultModeHint")}
            value={values.defaultMode}
            disabled={settings.saving}
            options={[
              { value: "work", label: t("settings.modeWork") },
              { value: "ask", label: t("settings.modeAsk") },
            ]}
            onValueChange={(defaultMode) => {
              void update({ defaultMode });
            }}
          />
          <SettingsSelect<SidePlacement>
            label={t("settings.defaultPlacementLabel")}
            hint={t("settings.defaultPlacementHint")}
            value={values.defaultPlacement}
            disabled={settings.saving}
            options={[
              { value: "beside", label: t("settings.placementBeside") },
              { value: "explorer", label: t("settings.placementExplorer") },
            ]}
            onValueChange={(defaultPlacement) => {
              void update({ defaultPlacement });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.sectionContext")}>
        <SettingsCard>
          <SettingsSelect<ForkStrategy>
            label={t("settings.forkStrategyLabel")}
            hint={t("settings.forkStrategyHint")}
            value={values.forkStrategy}
            disabled={settings.saving}
            options={[
              { value: "auto", label: t("settings.forkAuto") },
              { value: "native", label: t("settings.forkNative") },
              { value: "timeline", label: t("settings.forkTimeline") },
            ]}
            onValueChange={(forkStrategy) => {
              void update({ forkStrategy });
            }}
          />
          <SettingsSwitch
            label={t("settings.includeToolCallsLabel")}
            hint={t("settings.includeToolCallsHint")}
            value={values.includeToolCalls}
            disabled={settings.saving}
            onValueChange={(includeToolCalls) => {
              void update({ includeToolCalls });
            }}
          />
          <SettingsInput
            label={t("settings.maxContextCharsLabel")}
            hint={t("settings.maxContextCharsHint")}
            initialValue={String(values.maxContextChars)}
            error={charsError}
            disabled={settings.saving}
            onChangeText={(raw) =>
              handleNumericChange(raw, 4000, 80000, "maxContextChars", setCharsError)
            }
          />
          <SettingsInput
            label={t("settings.maxTimelineEntriesLabel")}
            hint={t("settings.maxTimelineEntriesHint")}
            initialValue={String(values.maxTimelineEntries)}
            error={entriesError}
            disabled={settings.saving}
            onChangeText={(raw) =>
              handleNumericChange(raw, 20, 300, "maxTimelineEntries", setEntriesError)
            }
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.sectionNotices")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settings.warnOnConflictLabel")}
            hint={t("settings.warnOnConflictHint")}
            value={values.warnOnConflict}
            disabled={settings.saving}
            onValueChange={(warnOnConflict) => {
              void update({ warnOnConflict });
            }}
          />
          <SettingsSwitch
            label={t("settings.notifyOnCompletionLabel")}
            hint={t("settings.notifyOnCompletionHint")}
            value={values.notifyOnCompletion}
            disabled={settings.saving}
            onValueChange={(notifyOnCompletion) => {
              void update({ notifyOnCompletion });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.sectionCommands")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settings.autoArchiveOnPromoteLabel")}
            hint={t("settings.autoArchiveOnPromoteHint")}
            value={values.autoArchiveOnPromote}
            disabled={settings.saving}
            onValueChange={(autoArchiveOnPromote) => {
              void update({ autoArchiveOnPromote });
            }}
          />
          <SettingsSwitch
            label={t("settings.registerBtwAliasLabel")}
            hint={t("settings.registerBtwAliasHint")}
            value={values.registerBtwAlias}
            disabled={settings.saving}
            onValueChange={(registerBtwAlias) => {
              void update({ registerBtwAlias });
            }}
          />
          <SettingsAction
            label={t("settings.resetLabel")}
            hint={t("settings.resetHint")}
            actionLabel={t("settings.resetAction")}
            disabled={settings.saving}
            onPress={() => {
              void handleReset();
            }}
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}

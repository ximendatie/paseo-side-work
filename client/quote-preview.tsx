import { all, visibleChats } from "./branch-dom";
import { HOST_SELECTORS as H } from "./selection-bar";
import { OpeningDraft } from "./opening-draft";
import { OpeningInput } from "./opening-input";
import { Platform, Text, View } from "react-native";
import {
  useTranslation, type PluginClientContext, type PluginHostProps,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import type { SideChatMetadata, SidePlacement } from "../shared/contracts";
import type { LaunchSideChatInput } from "./actions";
import { sideWorkMessages } from "./i18n";

function Quote({ theme, text }: Pick<PluginHostProps, "theme"> & { text: string }) {
  return (
    <View style={{ borderLeftWidth: 2, borderLeftColor: theme.colors.accent, paddingLeft: 12 }}>
      <Text selectable style={{ fontSize: 14, lineHeight: 21, color: theme.colors.foreground }}>{text}</Text>
    </View>
  );
}

// The SDK exposes draft mutations but no send command. Use the native
// button only within the visible, freshly created chat. Never send by RPC
// or simulate global keyboard shortcuts. Unknown host markup fails closed.
function submitNative(agentId: string, expected: string) {
  const matches = visibleChats().filter(c => c.agent === agentId);
  const root = matches.length === 1 && matches[0].composer;
  if (!root) return false;
  const input = root.querySelector(H.composerInput) as { value?: string } | null;
  if (!input || input.value !== expected) return false;
  const buttons = new Set(all(root, H.sendButton));
  for (const path of all(root, H.sendArrow)) {
    const control = path.closest(H.sendControl);
    if (control?.querySelector(H.sendStem)) buttons.add(control);
  }
  const [button] = buttons;
  if (buttons.size !== 1 || !button.clientWidth || button.closest(H.disabled)) return false;
  button.click();
  return true;
}

// Only a temporary editor. No conversation or draft in the layout params.
let nextPreview = 0;
export function showLaunchPreview(
  client: PluginClientContext, input: LaunchSideChatInput, placement: SidePlacement,
  onUnsent?: () => void,
) {
  const text = input.selectedExcerpts?.map(e => e.text).join("\n\n") || input.selectedText;
  if (!text) return;
  const layout = client.workspaceLayout(input.workspaceId);
  const panelId = `opening-${Date.now()}-${++nextPreview}`;
  const draft = Platform.OS === "web" && input.structuredQuote ? new OpeningDraft() : undefined;
  const ask = input.mode === "ask";
  const unregister = client.addWorkspacePanel({
    id: panelId, icon: "Quote", locations: [placement === "beside" ? "workspace" : "explorer"],
    title: sideWorkMessages.message(ask ? "bar.ask" : "bar.work"),
    Component: function Preview({ theme, workspaceId }) {
      const { t } = useTranslation(sideWorkMessages);
      if (workspaceId !== input.workspaceId) return null;
      if (draft) return <OpeningInput input={input} draft={draft} />;
      const muted = theme.colors.foregroundMuted;
      return (
        <View style={{ flex: 1, padding: 24, gap: 16 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Icon name="Quote" size={15} color={muted} />
            <Text style={{ color: muted, fontSize: 13 }}>{t(ask ? "bar.statusLaunchingAsk" : "bar.statusLaunchingWork")}</Text>
          </View>
          <ScrollView><Quote theme={theme} text={text} /></ScrollView>
        </View>
      );
    },
  });
  try {
    const { tabId } = layout.open({ panelId }, { placement: { type: placement } });
    let disposed = false;
    const isOpen = () => !disposed && layout.get().tabs.some(tab => tab.id === tabId);
    const release = () => {
      if (disposed) return;
      disposed = true;
      stop();
      void unregister();
    };
    const stop = layout.subscribe(() => { if (!isOpen()) release(); });
    return {
      draft,
      isOpen,
      submit: submitNative,
      onUnsent,
      close: () => {
        try { if (isOpen()) layout.close(tabId); } finally { release(); }
      },
    };
  } catch (error) {
    void unregister();
    throw error;
  }
}

// Metadata outlives the draft, so reopening a chat on another device still
// shows what it branched from without rewriting that device's composer.
export function mountQuotePill(
  client: PluginClientContext, agentId: string, workspaceId: string, meta: SideChatMetadata,
) {
  const text = meta.selectedExcerpt;
  if (!text) return;
  const chars = Array.from(text.replace(/\s+/g, " "));
  const label = chars.slice(0, 7).join("") + (chars.length > 7 ? "…" : "");
  const pill = client.addComposerPill({
    id: `side-quote-${agentId}`, workspaceId, agentId,
    button: {
      icon: "Quote", label, title: sideWorkMessages.message("bar.selectionPreview"),
      behavior: {
        kind: "popover",
        Content: function Source({ theme }) {
          const { t } = useTranslation(sideWorkMessages);
          return (
            <View style={{ width: 284, padding: 12, gap: 10 }}>
              <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                {meta.sourceLabel || t("bar.selectionPreview")}
              </Text>
              <ScrollView style={{ maxHeight: 260 }}><Quote text={text} theme={theme} /></ScrollView>
            </View>
          );
        },
      },
    },
  });
  return () => pill.remove();
}

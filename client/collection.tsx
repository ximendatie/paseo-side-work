import { useRef, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import {
  useTranslation,
  type PluginButtonContentProps,
  type PluginClientContext,
} from "@getpaseo/plugin/client";
import { copyText, Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { applyExcerptBatch, type LaunchSideChatOptions } from "./actions";
import { sideWorkMessages } from "./i18n";
import { MAX_TRAY_ITEMS, type SelectionTray } from "./selection-tray";

interface CollectionProps extends LaunchSideChatOptions {
  client: PluginClientContext;
  agentId: string;
  workspaceId: string;
  tray: SelectionTray;
}

export function mountCollection(props: CollectionProps) {
  const { client, agentId, workspaceId, tray } = props;
  const label = () => sideWorkMessages.message("bar.collection", { count: tray.size });
  const pill = client.addComposerPill({
    id: `side-collection-${agentId}`,
    agentId,
    workspaceId,
    button: {
      icon: "Layers",
      title: label(),
      behavior: {
        kind: "popover",
        Content: ({ theme, close }) => <Collection {...props} theme={theme} close={close} />,
      },
    },
  });
  let count = tray.size;
  const unsubscribe = tray.subscribe(() => {
    if (count === tray.size) return;
    count = tray.size;
    pill.update({ title: label(), label: label() });
  });
  return () => {
    unsubscribe();
    pill.remove();
  };
}

type Action = "work" | "ask" | "copy" | "quote";
type PanelProps = CollectionProps & Pick<PluginButtonContentProps, "theme" | "close">;

function Collection({ client, agentId, workspaceId, tray, theme, close, onSideChatCreated }: PanelProps) {
  const items = useSyncExternalStore(tray.subscribe, tray.list);
  const { t } = useTranslation(sideWorkMessages);
  const toast = useToast();
  const colors = theme.colors;
  const [excluded, setExcluded] = useState(new Set<string>());
  const [expanded, setExpanded] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [mode, setMode] = useState<"work" | "ask" | null>(null);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const ids = new Set(items.filter(item => !excluded.has(item.id)).map(item => item.id));

  const run = async (action: Action) => {
    if (!ids.size || running.current) return;
    const batch = tray.packageWith(null, ids);
    running.current = true;
    setBusy(true);
    try {
      const ok = await applyExcerptBatch(client, tray, batch,
        action === "copy" ? { kind: "copy", copyText } :
        action === "quote" ? { kind: "quote", agentId } : {
          kind: "launch", workspaceId, agentId, mode: action,
          question: question.trim() || undefined, onSideChatCreated,
        });
      if (!ok) {
        toast.error(t("bar.statusNoComposer"));
        return;
      }
      if (action === "copy") {
        toast.show(t("bar.copied"), { variant: "success" });
        return;
      }
      close();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(action === "copy" ? t("bar.statusCopyFailed") :
        action === "quote" ? t("bar.statusNoComposer") : t("bar.statusLaunchFailed", { message }));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const row = { flexDirection: "row", alignItems: "center", gap: 5 } as const;
  const muted = { fontSize: 12, color: colors.foregroundMuted };
  const button = (label: string, onPress: () => void, options: {
    icon?: string; primary?: boolean; disabled?: boolean; danger?: boolean;
  } = {}) => {
    const disabled = busy || options.disabled;
    const color = options.danger ? colors.statusDanger :
      options.primary ? colors.accentForeground : colors.foreground;
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={label}
        disabled={disabled} onPress={onPress}
        style={({ pressed }) => ({
          paddingHorizontal: options.icon ? 5 : 8, paddingVertical: 6, borderRadius: 7,
          opacity: disabled ? 0.35 : pressed ? 0.65 : 1,
          backgroundColor: options.primary ? colors.accent : options.icon ? "transparent" : colors.surface2,
        })}>
        {options.icon ? <Icon name={options.icon} size={15} color={color} /> :
          <Text style={{ fontSize: 12, fontWeight: "500", color }}>{label}</Text>}
      </Pressable>
    );
  };

  return (
    <View style={{ width: 340, maxWidth: "100%", padding: 12, gap: 10 }}>
      <View style={row}>
        <Text style={{ color: colors.foreground, fontWeight: "600", fontSize: 14, flex: 1 }}>
          {t("bar.collection", { count: items.length })} / {MAX_TRAY_ITEMS}
        </Text>
        {!!items.length && (confirmClear ? <>
          {button(t("bar.cancel"), () => setConfirmClear(false))}
          {button(t("bar.confirmClear"), () => { tray.clear(); close(); }, { danger: true })}
        </> : <>
          {button(ids.size === items.length ? t("bar.selectNone") : t("bar.selectAll"), () =>
            setExcluded(ids.size === items.length ? new Set(items.map(item => item.id)) : new Set()))}
          {button(t("bar.clearTray"), () => setConfirmClear(true))}
        </>)}
      </View>
      {!items.length ? <>
        <Text style={{ color: colors.foreground, fontSize: 13 }}>{t("bar.empty")}</Text>
        <Text style={muted}>{t("bar.scope")}</Text>
      </> : <>
        <ScrollView style={{ maxHeight: 270 }} contentContainerStyle={{ gap: 6 }}>
          {items.map((item, i) => {
            const checked = ids.has(item.id);
            const open = expanded === item.id;
            const source = item.sourceLabel || t("bar.chat");
            return (
              <View key={item.id} style={{ padding: 8, gap: 3, borderRadius: 9, borderWidth: 1,
                borderColor: colors.border, backgroundColor: colors.surface1 }}>
                <View style={row}>
                  <Pressable accessibilityRole="checkbox" aria-checked={checked} accessibilityState={{ checked }}
                    accessibilityLabel={`${i + 1} · ${source}`} disabled={busy}
                    style={{ ...row, flex: 1, paddingVertical: 5 }}
                    onPress={() => {
                      const next = new Set(excluded);
                      if (checked) next.add(item.id);
                      else next.delete(item.id);
                      setExcluded(next);
                    }}>
                    <Icon name={checked ? "SquareCheck" : "Square"} size={16}
                      color={checked ? colors.accent : colors.foregroundMuted} />
                    <Text numberOfLines={1} style={{ ...muted, flex: 1 }}>{i + 1} · {source}</Text>
                  </Pressable>
                  {button(t("bar.up"), () => tray.move(item.id, -1), { icon: "ArrowUp", disabled: !i })}
                  {button(t("bar.down"), () => tray.move(item.id, 1), { icon: "ArrowDown", disabled: i === items.length - 1 })}
                  {button(t("bar.remove"), () => tray.remove(item.id), { icon: "Trash2" })}
                </View>
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }}
                  accessibilityLabel={open ? t("bar.collapse") : t("bar.expand")}
                  onPress={() => setExpanded(open ? null : item.id)} style={row}>
                  <Text numberOfLines={open ? undefined : 2}
                    style={{ flex: 1, fontSize: 13, lineHeight: 19, color: checked ? colors.foreground : colors.foregroundMuted }}>
                    {item.text}
                  </Text>
                  <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={colors.foregroundMuted} />
                </Pressable>
              </View>
            );
          })}
        </ScrollView>
        <Text style={muted}>{t("bar.selected", { count: ids.size })} · {t("bar.usage")}</Text>
        {mode ? <>
          <TextInput value={question} onChangeText={setQuestion} placeholder={t("bar.question")}
            placeholderTextColor={colors.foregroundMuted} multiline editable={!busy}
            style={{ color: colors.foreground, minHeight: 54, maxHeight: 96, padding: 8,
              borderWidth: 1, borderRadius: 8, borderColor: colors.border, fontSize: 13 }} />
          <View style={{ ...row, justifyContent: "flex-end" }}>
            {button(t("bar.cancel"), () => setMode(null))}
            {button(t(mode === "work" ? "bar.work" : "bar.ask"), () => void run(mode),
              { primary: true, disabled: !ids.size })}
          </View>
        </> : <View style={{ ...row, flexWrap: "wrap", justifyContent: "space-between" }}>
          {button(t("bar.work"), () => setMode("work"), { primary: true, disabled: !ids.size })}
          {button(t("bar.ask"), () => setMode("ask"), { disabled: !ids.size })}
          {button(t("bar.quote"), () => void run("quote"), { disabled: !ids.size })}
          {button(t("bar.copy"), () => void run("copy"), { disabled: !ids.size })}
        </View>}
      </>}
    </View>
  );
}

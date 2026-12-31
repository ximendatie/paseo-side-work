import { installBranchUI } from "./client/branch-ui";
import { QUOTE_SOURCE, searchBranchQuote } from "./shared/branch-quote";
import { settingsRpc } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { copyText } from "@getpaseo/plugin/client/ui";
import { Platform } from "react-native";
import { showLaunchPreview, mountQuotePill } from "./client/quote-preview";
import { launchSideChat, runMergeBack, type LaunchSideChatInput } from "./client/actions";
import { mountCollection } from "./client/collection";
import { commandIds, slashNames } from "./client/command-ids";
import { sideWorkMessages } from "./client/i18n";
import { installSelectionBar } from "./client/selection-bar";
import { SideWorkSettingsScreen } from "./client/settings-screen";
import { installSideControls } from "./client/side-controls";
import { sideWorkSettingsDefinition, SideWorkSettingsSchema } from "./shared/settings";

const SETTINGS_SCREEN_ID = "side-work-settings";

export default function contribute(client: PluginClientContext) {
  let disposed = false;
  const cleanups: Array<() => void> = [];

  cleanups.push(client.addAttachmentSource({
    id: QUOTE_SOURCE,
    title: sideWorkMessages.message("bar.branchQuote"),
    icon: "Quote",
    pickerTitle: sideWorkMessages.message("bar.branchQuote"),
    searchPlaceholder: sideWorkMessages.message("bar.quoteSearch"),
    search: searchBranchQuote,
  }));

  const branches = Platform.OS === "web" ? installBranchUI(client) : undefined;
  if (branches) cleanups.push(branches.dispose);
  const sideControls = installSideControls(client, {
    copyText,
    mountQuote: branches ? (_client, id, _workspace, meta) => branches.track(id, meta) : mountQuotePill,
  });
  let placement: "beside" | "explorer" = "beside";
  const showPreview = (input: LaunchSideChatInput) => showLaunchPreview(client, input, placement,
    () => branches?.toast(client.i18n.t(sideWorkMessages, "bar.openingUnsent")));
  cleanups.push(() => sideControls.dispose());

  cleanups.push(
    client.addSettingsScreen({
      id: SETTINGS_SCREEN_ID,
      title: sideWorkMessages.message("settings.title"),
      icon: "PanelRight",
      Component: props => <SideWorkSettingsScreen {...props} onPlacement={next => { placement = next; }} />,
    }),
  );

  cleanups.push(
    client.addSlashCommand({
      context: "agent",
      name: slashNames.work,
      description: sideWorkMessages.message("commands.sideDescription"),
      argumentHint: sideWorkMessages.message("commands.sideArgHint"),
      onSubmit: async (ctx) => {
        await launchSideChat(
          client,
          {
            workspaceId: ctx.workspace.id,
            parentAgentId: ctx.agent.id,
            mode: "work",
            question: ctx.args.trim() || undefined,
          },
          { onSideChatCreated: sideControls.registerSideAgent },
        );
      },
    }),
  );

  cleanups.push(
    client.addSlashCommand({
      context: "agent",
      name: slashNames.ask,
      description: sideWorkMessages.message("commands.sideAskDescription"),
      argumentHint: sideWorkMessages.message("commands.sideAskArgHint"),
      onSubmit: async (ctx) => {
        await launchSideChat(
          client,
          {
            workspaceId: ctx.workspace.id,
            parentAgentId: ctx.agent.id,
            mode: "ask",
            question: ctx.args.trim() || undefined,
          },
          { onSideChatCreated: sideControls.registerSideAgent },
        );
      },
    }),
  );

  // Register `/btw` only when explicitly enabled in settings to avoid colliding
  // with `paseo-sidechat` or other plugins that already own `/btw`.
  let stopBtwCommand: (() => void) | null = null;
  void client
    .rpc(settingsRpc(sideWorkSettingsDefinition.id).read, {})
    .then((res) => {
      if (disposed || res.status !== "ready") return;
      const parsed = SideWorkSettingsSchema.safeParse(res.values);
      if (!parsed.success) return;
      placement = parsed.data.defaultPlacement;
      if (!parsed.data.registerBtwAlias) return;
      stopBtwCommand = client.addSlashCommand({
        context: "agent",
        name: "btw",
        description: sideWorkMessages.message("commands.btwDescription"),
        argumentHint: sideWorkMessages.message("commands.sideAskArgHint"),
        onSubmit: async (ctx) => {
          await launchSideChat(
            client,
            {
              workspaceId: ctx.workspace.id,
              parentAgentId: ctx.agent.id,
              mode: "ask",
              question: ctx.args.trim() || undefined,
            },
            { onSideChatCreated: sideControls.registerSideAgent },
          );
        },
      });
    })
    .catch(() => {
      // Safe fallback: `/side-ask` is always available without `/btw`.
    });

  cleanups.push(
    client.addSlashCommand({
      context: "agent",
      name: slashNames.mergeBack,
      description: sideWorkMessages.message("commands.mergeBackDescription"),
      argumentHint: "",
      onSubmit: async (ctx) => {
        await runMergeBack(
          client,
          {
            workspaceId: ctx.workspace.id,
            sideAgentId: ctx.agent.id,
          },
          { copyText },
        );
      },
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: commandIds.openWork,
      context: "agent",
      title: sideWorkMessages.message("commandCenter.openWork"),
      icon: "PanelRight",
      keywords: ["side", "chat", "work", "codex", "侧边"],
      onSelect: async (ctx) => {
        await launchSideChat(
          client,
          {
            workspaceId: ctx.workspace.id,
            parentAgentId: ctx.agent.id,
            mode: "work",
          },
          { onSideChatCreated: sideControls.registerSideAgent },
        );
      },
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: commandIds.openAsk,
      context: "agent",
      title: sideWorkMessages.message("commandCenter.openAsk"),
      icon: "MessageCircleQuestion",
      keywords: ["btw", "ask", "side", "只读", "快问"],
      onSelect: async (ctx) => {
        await launchSideChat(
          client,
          {
            workspaceId: ctx.workspace.id,
            parentAgentId: ctx.agent.id,
            mode: "ask",
          },
          { onSideChatCreated: sideControls.registerSideAgent },
        );
      },
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: commandIds.mergeBack,
      context: "agent",
      title: sideWorkMessages.message("commandCenter.mergeBack"),
      icon: "GitMerge",
      keywords: ["merge", "back", "side", "回流", "主线程"],
      onSelect: async (ctx) => {
        await runMergeBack(
          client,
          {
            workspaceId: ctx.workspace.id,
            sideAgentId: ctx.agent.id,
          },
          { copyText },
        );
      },
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: commandIds.settings,
      context: "global",
      title: sideWorkMessages.message("commandCenter.openSettings"),
      icon: "Settings",
      keywords: ["side", "settings", "fork", "btw", "设置"],
      onSelect: (ctx) => {
        ctx.openSettings(SETTINGS_SCREEN_ID);
      },
    }),
  );

  // Install document listeners only once the host has accepted all registrations.
  cleanups.push(
    installSelectionBar(client, {
      isWeb: Platform.OS === "web",
      showPreview,
      mountTray: (agentId, workspaceId, tray) => mountCollection({
        client, agentId, workspaceId, tray, showPreview, onSideChatCreated: sideControls.registerSideAgent,
      }),
      copyText,
      onSideChatCreated: sideControls.registerSideAgent,
    }),
  );

  return () => {
    disposed = true;
    stopBtwCommand?.();
    for (const cleanup of cleanups.reverse()) {
      cleanup();
    }
  };
}

import { quoteItem, searchBranchQuote } from "./shared/branch-quote";
import { installSideMonitor } from "./server/side-monitor";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  archiveSideChatRpc,
  mergeBackSideChatRpc,
  parseSideChatFromAgent,
  promoteSideChatRpc,
  startSideChatRpc,
} from "./shared/contracts";
import {
  DEFAULT_SIDE_WORK_SETTINGS,
  sideWorkSettingsDefinition,
  type SideWorkSettings,
} from "./shared/settings";
import {
  archiveSideChat,
  mergeBackSideChat,
  promoteSideChat,
  startSideChat,
} from "./server/side-service";

export default function contribute(server: PluginServerContext) {
  const settingsStore = server.registerSettings(sideWorkSettingsDefinition);
  let currentSettings: SideWorkSettings = { ...DEFAULT_SIDE_WORK_SETTINGS };

  const syncSettings = (state: { status: string; values?: SideWorkSettings }) => {
    currentSettings =
      state.status === "ready" && state.values
        ? { ...DEFAULT_SIDE_WORK_SETTINGS, ...state.values }
        : { ...DEFAULT_SIDE_WORK_SETTINGS };
  };

  void settingsStore.read().then(syncSettings).catch(() => {});
  const stopSettings = settingsStore.subscribe(syncSettings);
  const stopMonitor = installSideMonitor(server, () => currentSettings);

  // The native attachment picker can retrieve a branch by ID, never list
  // excerpts across unrelated workspaces on an empty query.
  server.handle(searchBranchQuote, async ({ query }, { paseo }) => {
    const link = /^paseo:\/\/h\/([^/]+)\/agent\/([^/]+)$/.exec(query.trim());
    const id = link?.[2] ?? query.trim();
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) return { items: [] };
    const handle = paseo.agents.ref(id);
    if (link && link[1] !== encodeURIComponent(handle.address.serverId)) return { items: [] };
    const agent = (await handle.refresh())?.agent;
    if (!agent || agent.archivedAt) return { items: [] };
    const side = parseSideChatFromAgent(agent);
    return { items: side?.origins?.length
      ? [quoteItem(handle.address.serverId, side.parentAgentId, id, side.origins)] : [] };
  });

  server.handle(startSideChatRpc, (input, ctx) => startSideChat(input, ctx, currentSettings));
  server.handle(mergeBackSideChatRpc, (input, ctx) => mergeBackSideChat(input, ctx));
  server.handle(promoteSideChatRpc, (input, ctx) => promoteSideChat(input, ctx, currentSettings));
  server.handle(archiveSideChatRpc, (input, ctx) => archiveSideChat(input, ctx));

  const stopSessionHook = server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose !== "interactive") return;
    const meta = parseSideChatFromAgent({
      workspaceId: request.workspaceId,
      metadata: request.metadata,
      labels: request.labels,
    });
    if (!meta || meta.mode !== "ask") return;

    return {
      ...request,
      appendSystemPrompt: [
        ...(request.appendSystemPrompt ?? []),
        "Reminder: This is a read-only Side Ask chat. Do not modify workspace files or run mutating commands unless the user explicitly asks you to switch to editing.",
      ],
    };
  });

  return () => {
    stopSessionHook();
    stopMonitor();
    stopSettings();
  };
}

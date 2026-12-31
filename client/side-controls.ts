import type {
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import type { PluginText } from "@getpaseo/plugin";
import { parseSideChatFromAgent, type SideChatMetadata } from "../shared/contracts";
import {
  runArchiveSideChat,
  runMergeBack,
  runPromoteSideChat,
  type MergeBackOptions,
} from "./actions";
import { installSideNotices } from "./side-notices";
import { sideWorkMessages } from "./i18n";

interface TrackedAgent {
  workspaceId: string;
  meta: SideChatMetadata;
  pill: PluginButtonRegistration<PluginText>;
  removeQuote?: () => void;
}

export interface SideControlsHandle {
  registerSideAgent(agentId: string, workspaceId: string, meta: SideChatMetadata): void;
  dispose(): void;
}

export interface SideControlsOptions {
  mountQuote?: (client: PluginClientContext, agentId: string, workspaceId: string, meta: SideChatMetadata) => (() => void) | undefined;
  copyText?: MergeBackOptions["copyText"];
}

type AgentLike = {
  id: string;
  workspaceId?: string | null;
  createdAt?: string | null;
  archivedAt?: string | null;
  metadata?: Readonly<Record<string, unknown>> | null;
  labels?: Readonly<Record<string, string>> | null;
};

export function installSideControls(
  client: PluginClientContext,
  options?: SideControlsOptions,
): SideControlsHandle {
  let disposed = false;
  const notices = installSideNotices(client);
  const tracked = new Map<string, TrackedAgent>();
  let unsubscribeList: (() => void) | null = null;

  const removePill = (agentId: string) => {
    notices.dismiss(agentId);
    const existing = tracked.get(agentId);
    if (!existing) return;
    existing.removeQuote?.();
    existing.pill.remove();
    tracked.delete(agentId);
  };

  const ensurePill = (agentId: string, workspaceId: string, meta: SideChatMetadata) => {
    if (disposed) return;
    const existing = tracked.get(agentId);
    if (
      existing &&
      existing.workspaceId === workspaceId &&
      existing.meta.mode === meta.mode &&
      existing.meta.parentAgentId === meta.parentAgentId &&
      (!meta.quotedMessageIds || meta.quotedMessageIds.join() === existing.meta.quotedMessageIds?.join()) &&
      (!meta.origins || existing.meta.origins) &&
      (!meta.contextStats || existing.meta.contextStats) &&
      (!meta.selectedExcerpt || existing.meta.selectedExcerpt === meta.selectedExcerpt)
    ) {
      return;
    }
    if (existing) {
      removePill(agentId);
    }

    const modeLabel =
      meta.mode === "ask"
        ? sideWorkMessages.message("pill.askLabel")
        : sideWorkMessages.message("pill.workLabel");
    let pillRef: PluginButtonRegistration<PluginText> | null = null;

    const runWithBusyState = async (busyLabel: PluginText, work: () => Promise<void>) => {
      if (disposed) return;
      pillRef?.update({ disabled: true, label: busyLabel });
      try {
        await work();
      } catch (error) {
        console.error("[side-work] composer pill action failed", error);
      } finally {
        if (!disposed && tracked.has(agentId)) {
          pillRef?.update({ disabled: false, label: modeLabel });
        }
      }
    };

    const removeQuote = options?.mountQuote?.(client, agentId, workspaceId, meta);
    const pill = client.addComposerPill({
      id: `side-controls-${agentId}`,
      workspaceId,
      agentId,
      button: {
        title: modeLabel,
        label: modeLabel,
        icon: meta.mode === "ask" ? "MessageCircleQuestion" : "PanelRight",
        behavior: {
          kind: "menu",
          items: [
            {
              kind: "item",
              id: "merge-back",
              title: sideWorkMessages.message("pill.mergeBack"),
              icon: "GitMerge",
              behavior: {
                kind: "action",
                onPress: () =>
                  runWithBusyState(sideWorkMessages.message("pill.busyMergeBack"), async () => {
                    await runMergeBack(
                      client,
                      {
                        workspaceId,
                        sideAgentId: agentId,
                        parentAgentId: meta.parentAgentId,
                      },
                      { copyText: options?.copyText },
                    );
                  }),
              },
            },
            {
              kind: "item",
              id: "promote-worktree",
              title: sideWorkMessages.message("pill.promoteWorktree"),
              icon: "GitBranch",
              behavior: {
                kind: "action",
                onPress: () =>
                  runWithBusyState(sideWorkMessages.message("pill.busyPromote"), async () => {
                    const res = await runPromoteSideChat(client, {
                      workspaceId,
                      sideAgentId: agentId,
                      isolateWorktree: true,
                    });
                    if (res.archivedSource) removePill(agentId);
                  }),
              },
            },
            {
              kind: "item",
              id: "promote-worktree-archive",
              title: sideWorkMessages.message("pill.promoteAndArchive"),
              icon: "GitFork",
              behavior: {
                kind: "action",
                onPress: () =>
                  runWithBusyState(sideWorkMessages.message("pill.busyPromote"), async () => {
                    const res = await runPromoteSideChat(client, {
                      workspaceId,
                      sideAgentId: agentId,
                      isolateWorktree: true,
                      archiveSource: true,
                    });
                    if (res.archivedSource) removePill(agentId);
                  }),
              },
            },
            {
              kind: "item",
              id: "open-main-tab",
              title: sideWorkMessages.message("pill.moveToMainTab"),
              icon: "ExternalLink",
              behavior: {
                kind: "action",
                onPress: () => {
                  try {
                    const layout = client.workspaceLayout(workspaceId);
                    layout.open(
                      { panelId: "paseo/agent", params: { agentId } },
                      { placement: { type: "focused" } },
                    );
                  } catch (error) {
                    console.error("[side-work] failed to move side chat to main tab", error);
                  }
                },
              },
            },
            { id: "sep-1", kind: "separator" },
            {
              kind: "item",
              id: "archive-side",
              title: sideWorkMessages.message("pill.archiveSide"),
              icon: "Archive",
              behavior: {
                kind: "action",
                onPress: () =>
                  runWithBusyState(sideWorkMessages.message("pill.busyArchive"), async () => {
                    await runArchiveSideChat(client, { workspaceId, sideAgentId: agentId });
                    removePill(agentId);
                  }),
              },
            },
          ],
        },
      },
    });
    pillRef = pill;
    tracked.set(agentId, { workspaceId, meta, pill, removeQuote });
  };

  const syncSingleAgent = (agent: AgentLike) => {
    if (disposed) return;
    if (agent.archivedAt) {
      removePill(agent.id);
      return;
    }
    const meta = parseSideChatFromAgent(agent);
    const workspaceId = agent.workspaceId ?? meta?.workspaceId ?? null;
    if (!meta || !workspaceId) {
      removePill(agent.id);
      return;
    }
    ensurePill(agent.id, workspaceId, meta);
  };

  const syncEntries = (entries: readonly { agent: AgentLike }[]) => {
    if (disposed) return;
    const activeIds = new Set<string>();
    for (const entry of entries) {
      const { agent } = entry;
      if (agent.archivedAt) continue;
      const meta = parseSideChatFromAgent(agent);
      const workspaceId = agent.workspaceId ?? meta?.workspaceId ?? null;
      if (!meta || !workspaceId) continue;
      activeIds.add(agent.id);
      ensurePill(agent.id, workspaceId, meta);
    }

    for (const agentId of [...tracked.keys()]) {
      if (!activeIds.has(agentId)) {
        removePill(agentId);
      }
    }
  };

  void client.paseo.agents
    .list({
      filter: {
        labels: {
          "side-work.role": "side-chat",
        },
      },
      page: { limit: 100 },
      subscribe: {},
    })
    .then((result) => {
      if (disposed) {
        void result.subscription?.release();
        return;
      }
      syncEntries(result.entries);
      if (result.subscription) {
        const sub = result.subscription;
        const stopObs = sub.subscribe({
          snapshot: (snap) => syncEntries(snap.entries),
          // Incremental agent_update messages are already delivered to client.paseo.agents.subscribe.
          update: () => {},
        });
        unsubscribeList = () => {
          stopObs();
          void sub.release();
        };
      }
    })
    .catch(() => {
      // Fallback: slash commands and selection bar still operate; registerSideAgent mounts newly created pills.
    });

  const stopAgentEvents = client.paseo.agents.subscribe((update) => {
    if (disposed) return;
    if (update.kind === "remove") {
      removePill(update.agentId);
      return;
    }
    if (update.kind === "upsert") {
      syncSingleAgent(update.agent);
    }
  });

  const dispose = () => {
    disposed = true;
    notices.dispose();
    stopAgentEvents();
    unsubscribeList?.();
    unsubscribeList = null;
    for (const item of tracked.values()) {
      item.removeQuote?.();
      item.pill.remove();
    }
    tracked.clear();
  };

  return {
    registerSideAgent: ensurePill,
    dispose,
  };
}

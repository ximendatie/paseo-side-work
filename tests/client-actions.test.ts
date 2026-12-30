import assert from "node:assert/strict";
import test from "node:test";
import type {
  PluginClientContext,
  PluginComposer,
  PluginWorkspaceLayoutState,
} from "@getpaseo/plugin/client";
import {
  launchSideChat,
  resolveParentTabAction,
  runMergeBack,
  waitForComposer,
} from "../client/actions.ts";
import { commandIds, slashNames } from "../client/command-ids.ts";
import { installSideControls } from "../client/side-controls.ts";

function makeComposer(initialPrompt = ""): {
  composer: PluginComposer;
  inserted: string[];
  focusedCount: () => number;
} {
  let prompt = initialPrompt;
  const inserted: string[] = [];
  let focusCalls = 0;
  const composer = {
    context: "agent" as const,
    get prompt() {
      return prompt;
    },
    attachments: [],
    agent: {
      provider: "claude",
      model: "claude-sonnet-4-6",
      mode: null,
      thinking: null,
      options: {},
      metadata: {},
    },
    setPrompt(text: string) {
      prompt = text;
    },
    insertText(text: string) {
      inserted.push(text);
      prompt += text;
    },
    async focus() {
      focusCalls += 1;
    },
  } as unknown as PluginComposer;

  return {
    composer,
    inserted,
    focusedCount: () => focusCalls,
  };
}

test("resolveParentTabAction focuses existing parent tab or opens in non-side main pane", () => {
  const withOpenParent: PluginWorkspaceLayoutState = {
    panes: [
      { id: "pane_left", kind: "main", tabIds: ["tab_parent"], activeTabId: "tab_parent" },
      { id: "pane_right", kind: "main", tabIds: ["tab_side"], activeTabId: "tab_side" },
    ],
    tabs: [
      {
        id: "tab_parent",
        paneId: "pane_left",
        panelId: "paseo/agent",
        params: { agentId: "agent_parent" },
        locations: ["workspace"],
        title: "Main",
        modified: false,
      },
      {
        id: "tab_side",
        paneId: "pane_right",
        panelId: "paseo/agent",
        params: { agentId: "agent_side" },
        locations: ["workspace"],
        title: "Side",
        modified: false,
      },
    ],
    focusedPaneId: "pane_right",
    focusedTabId: "tab_side",
    explorer: { visible: false },
  };

  assert.deepEqual(resolveParentTabAction(withOpenParent, "agent_parent", "agent_side"), {
    kind: "focus",
    tabId: "tab_parent",
  });

  const withClosedParent: PluginWorkspaceLayoutState = {
    ...withOpenParent,
    panes: [
      { id: "pane_left", kind: "main", tabIds: ["tab_other"], activeTabId: "tab_other" },
      { id: "pane_right", kind: "main", tabIds: ["tab_side"], activeTabId: "tab_side" },
    ],
    tabs: [
      {
        id: "tab_other",
        paneId: "pane_left",
        panelId: "paseo/file",
        params: { path: "README.md" },
        locations: ["workspace"],
        title: "README.md",
        modified: false,
      },
      withOpenParent.tabs[1]!,
    ],
  };

  assert.deepEqual(resolveParentTabAction(withClosedParent, "agent_parent", "agent_side"), {
    kind: "open",
    placement: { type: "pane", paneId: "pane_left" },
  });
});

test("waitForComposer retries until target composer mounts asynchronously", async () => {
  const { composer } = makeComposer();
  let calls = 0;
  const mockClient = {
    composers: () => {
      calls += 1;
      return calls >= 3 ? [composer] : [];
    },
  };

  const found = await waitForComposer(mockClient, { agentId: "agent_parent" }, { timeoutMs: 300, intervalMs: 10 });
  assert.equal(found, composer);
  assert.ok(calls >= 3);
});

test("runMergeBack never pastes into side composer when parent composer is missing and falls back to copyText", async () => {
  const sideComposer = makeComposer("side draft");
  let copiedText = "";

  const mockClient = {
    rpc: async () => ({
      parentAgentId: "agent_parent",
      sideTitle: "[Side] Debug",
      summaryMarkdown: "> **Merged from Side Chat**\n\nFixed it.",
      assistantTurns: 1,
      toolCalls: 0,
    }),
    workspaceLayout: () => ({
      get: () => ({ panes: [], tabs: [], focusedPaneId: null, focusedTabId: null, explorer: { visible: false } }),
      focus: () => {},
      open: () => ({ tabId: "t1", paneId: "p1" }),
    }),
    composers: (selector: { agentId?: string; focused?: boolean }) => {
      if (selector.focused) return [sideComposer.composer];
      return [];
    },
  } as unknown as PluginClientContext;

  const res = await runMergeBack(
    mockClient,
    { workspaceId: "ws_1", sideAgentId: "agent_side" },
    {
      composerTimeoutMs: 40,
      copyText: async (text) => {
        copiedText = text;
      },
    },
  );

  assert.equal(res.inserted, false);
  assert.equal(res.copiedFallback, true);
  assert.equal(sideComposer.inserted.length, 0);
  assert.match(copiedText, /Merged from Side Chat/);
});

test("launchSideChat registers side controls immediately and focuses empty side composer", async () => {
  const sideComposer = makeComposer();
  let registeredId = "";
  let openedPlacement: unknown = null;

  const mockClient = {
    rpc: async () => ({
      agentId: "agent_new_side",
      workspaceId: "ws_1",
      title: "[Side] Task",
      mode: "work" as const,
      placement: "beside" as const,
      contextStats: { includedMessages: 2, includedToolCalls: 1, charCount: 200, truncated: false },
    }),
    workspaceLayout: () => ({
      open: (_target: unknown, opts: { placement?: unknown }) => {
        openedPlacement = opts.placement;
        return { tabId: "t_side", paneId: "pane_right" };
      },
    }),
    composers: (selector: { agentId?: string }) =>
      selector.agentId === "agent_new_side" ? [sideComposer.composer] : [],
  } as unknown as PluginClientContext;

  await launchSideChat(
    mockClient,
    { workspaceId: "ws_1", parentAgentId: "agent_main", mode: "work" },
    {
      onSideChatCreated: (id) => {
        registeredId = id;
      },
      composerTimeoutMs: 50,
    },
  );

  assert.equal(registeredId, "agent_new_side");
  assert.deepEqual(openedPlacement, { type: "beside" });
  assert.equal(sideComposer.focusedCount(), 1);
});

test("launchSideChat with deferPrompt prefills quoted excerpt into side composer without sending", async () => {
  const sideComposer = makeComposer("");
  let rpcPayload: Record<string, unknown> | null = null;
  let openedPlacement: unknown = null;

  const mockClient = {
    rpc: async (_contract: unknown, input: Record<string, unknown>) => {
      rpcPayload = input;
      return {
        agentId: "agent_prefill_side",
        workspaceId: "ws_1",
        title: "[Side] Backoff",
        mode: "work",
        placement: "beside",
        contextStats: { includedMessages: 2, includedToolCalls: 0, charCount: 40, truncated: false },
      };
    },
    workspaceLayout: () => ({
      open: (_target: unknown, opts: { placement: unknown }) => {
        openedPlacement = opts.placement;
      },
    }),
    composers: (selector?: { agentId?: string }) =>
      selector?.agentId === "agent_prefill_side" ? [sideComposer.composer] : [],
  } as unknown as PluginClientContext;

  await launchSideChat(mockClient, {
    workspaceId: "ws_1",
    parentAgentId: "agent_main",
    mode: "work",
    selectedText: "Use exponential backoff",
    deferPrompt: true,
    prefillMarkdown: "> Use exponential backoff",
  });

  assert.equal(rpcPayload?.["deferPrompt"], true);
  assert.equal("prefillMarkdown" in (rpcPayload ?? {}), false);
  assert.deepEqual(openedPlacement, { type: "beside" });
  assert.equal(sideComposer.composer.prompt, "> Use exponential backoff\n\n");
  assert.equal(sideComposer.focusedCount(), 1);
});

test("installSideControls filters side-chat labels and processes incremental agent updates without list storms", async () => {
  let listCalls = 0;
  let capturedFilter: unknown = null;
  const mountedPills = new Map<string, { removed: boolean }>();
  let sendNotice!: (event: unknown) => void;
  let unsubscribed = false;
  let agentEventListener: ((update: unknown) => void) | null = null;

  const mockClient = {
    subscribe: (contract: { name: string }, _: unknown, callback: typeof sendNotice) => {
      assert.equal(contract.name, "side-work.notices");
      sendNotice = callback;
      return Object.assign(() => { unsubscribed = true; }, { ready: Promise.resolve() });
    },
    addComposerPill: (contrib: { id: string; agentId: string }) => {
      const record = { removed: false };
      mountedPills.set(contrib.agentId, record);
      return {
        update: () => {},
        remove: () => {
          record.removed = true;
        },
      };
    },
    paseo: {
      agents: {
        list: async (opts: { filter?: unknown }) => {
          listCalls += 1;
          capturedFilter = opts.filter;
          return {
            entries: [],
            subscription: {
              subscribe: () => () => {},
              release: async () => {},
            },
          };
        },
        subscribe: (fn: (update: unknown) => void) => {
          agentEventListener = fn;
          return () => {};
        },
      },
    },
  } as unknown as PluginClientContext;

  const controls = installSideControls(mockClient);
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(listCalls, 1);
  assert.deepEqual(capturedFilter, { labels: { "side-work.role": "side-chat" } });

  // Incremental upsert of a side chat via labels only (no metadata)
  agentEventListener?.({
    kind: "upsert",
    agent: {
      id: "agent_s1",
      workspaceId: "ws_1",
      archivedAt: null,
      metadata: null,
      labels: {
        "side-work.role": "side-chat",
        "side-work.mode": "ask",
        "side-work.parent": "agent_main",
      },
    },
  });
  assert.equal(mountedPills.get("agent_s1")?.removed, false);
  // Must NOT trigger extra agents.list() RPCs!
  assert.equal(listCalls, 1);

  sendNotice({
    kind: "completed", title: "Done", workspaceId: "ws_1",
    sideAgentId: "agent_s1", parentAgentId: "agent_main",
  });
  assert.equal(mountedPills.get("agent_main")?.removed, false);

  // Archiving removes the pill and its parent notice incrementally
  agentEventListener?.({
    kind: "upsert",
    agent: {
      id: "agent_s1",
      workspaceId: "ws_1",
      archivedAt: "2026-12-27T08:00:00.000Z",
      labels: {
        "side-work.role": "side-chat",
        "side-work.mode": "ask",
        "side-work.parent": "agent_main",
      },
    },
  });
  assert.equal(mountedPills.get("agent_s1")?.removed, true);
  assert.equal(listCalls, 1);

  assert.equal(mountedPills.get("agent_main")?.removed, true);
  controls.dispose();
  assert.equal(unsubscribed, true);
});

test("runPromoteSideChat closes side tab when archivedSource is true and falls back to composer focus", async () => {
  let closedTabId = "";
  const newComposer = makeComposer();
  const { runPromoteSideChat } = await import("../client/actions.ts");

  const mockClient = {
    rpc: async () => ({
      workspaceId: "ws_new_wt",
      agentId: "agent_promoted",
      isolated: true,
      title: "Fix Redis",
      branchName: "side/fix-redis",
      archivedSource: true,
    }),
    workspaceLayout: (wsId: string) => {
      if (wsId === "ws_new_wt") {
        throw new Error("Workspace not hydrated yet");
      }
      return {
        get: () => ({
          panes: [],
          tabs: [
            {
              id: "tab_side_old",
              paneId: "pane_right",
              panelId: "paseo/agent",
              params: { agentId: "agent_side" },
              locations: ["workspace"],
              title: "Side",
              modified: false,
            },
          ],
          focusedPaneId: null,
          focusedTabId: null,
          explorer: { visible: false },
        }),
        close: (id: string) => {
          closedTabId = id;
        },
        open: () => ({ tabId: "t", paneId: "p" }),
      };
    },
    composers: (selector: { agentId?: string }) =>
      selector.agentId === "agent_promoted" ? [newComposer.composer] : [],
  } as unknown as PluginClientContext;

  const res = await runPromoteSideChat(mockClient, {
    workspaceId: "ws_main",
    sideAgentId: "agent_side",
    isolateWorktree: true,
    archiveSource: true,
  });

  assert.equal(res.branchName, "side/fix-redis");
  assert.equal(closedTabId, "tab_side_old");
  assert.equal(newComposer.focusedCount(), 1);
});

test("sideWorkMessages passes Paseo i18n validation and resolves both en and zh-CN locales", async () => {
  const { sideWorkMessages } = await import("../client/i18n.ts");
  assert.ok(sideWorkMessages.resources.en);
  assert.ok(sideWorkMessages.resources["zh-CN"]);
  const msg = sideWorkMessages.message("bar.trayCount", { count: 3 });
  assert.ok(msg);
  assert.equal(sideWorkMessages.resources.en.pill.workLabel, "Side Work");
  assert.equal(sideWorkMessages.resources["zh-CN"].pill.workLabel, "侧边干活");
});

test("desktop command IDs are valid and default commands leave Side Chat aliases free", () => {
  const ids = Object.values(commandIds);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[a-z][a-z0-9_-]*$/);
  const names = Object.values(slashNames);
  assert.equal(new Set([...names, "side", "btw", "fork"]).size, names.length + 3);
});

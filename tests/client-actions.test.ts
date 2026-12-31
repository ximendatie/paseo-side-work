import assert from "node:assert/strict";
import test from "node:test";
import type {
  PluginClientContext,
  PluginComposer,
  PluginWorkspaceLayoutState,
} from "@getpaseo/plugin/client";
import {
  applyExcerptBatch,
  launchSideChat,
  resolveParentTabAction,
  runMergeBack,
  waitForComposer,
} from "../client/actions.ts";
import { commandIds, slashNames } from "../client/command-ids.ts";
import { installSideControls } from "../client/side-controls.ts";
import { SelectionTray } from "../client/selection-tray.ts";
import { QUOTE_SOURCE, quoteItem } from "../shared/branch-quote.ts";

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
  assert.equal(sideComposer.focusedCount(), 2); // Mount, then position the caret after paint.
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

const draftInput = {
  workspaceId: "w", parentAgentId: "parent", mode: "ask" as const,
  selectedText: "first\nsecond", deferPrompt: true,
};
const draftResult = { agentId: "side", workspaceId: "w", placement: "beside", mode: "ask" };

test("the quote preview precedes creation, then hands off to the native chat and its mounted draft", async () => {
  const events: string[] = [];
  let draft = "";
  let caret = 0;
  const client = {
    rpc: async () => {
      events.push("rpc");
      return draftResult;
    },
    workspaceLayout: () => ({
      open(target: unknown) {
        assert.deepEqual(target, { panelId: "paseo/agent", params: { agentId: "side" } });
        events.push("open");
        return { tabId: "side-tab" };
      },
      get: () => ({ focusedTabId: "side-tab" }),
    }),
    composers: (selector: unknown) => {
      assert.deepEqual(selector, { agentId: "side" });
      return [{
        prompt: draft,
        focus: async (opts?: { selection: { end: number } }) => {
          if (!opts) draft = "typed while opening";
          else caret = opts.selection.end;
        },
        setPrompt: (value: string) => {
          setTimeout(() => { draft = value; }, 5);
        },
      }];
    },
  } as unknown as PluginClientContext;
  const res = await launchSideChat(client, draftInput, {
    showPreview: () => {
      events.push("preview");
      return { isOpen: () => true, close: () => { events.push("close"); } };
    },
  });
  assert.deepEqual(events, ["preview", "rpc", "open", "close"]);
  assert.equal(res.prefilled, true);
  assert.equal(draft, "> first\n> second\n\ntyped while opening");
  assert.equal(caret, draft.length);
});

test("closing a preview never reopens it and a failed create cleans it up", async () => {
  let cleaned = 0;
  const options = { showPreview: () => ({
    isOpen: () => false, close: () => { cleaned++; },
  }) };
  const client = {
    rpc: async () => draftResult,
    workspaceLayout: () => assert.fail("do not reopen a dismissed tab"),
  } as unknown as PluginClientContext;
  assert.equal((await launchSideChat(client, draftInput, options)).prefilled, false);
  client.rpc = async () => { throw new Error("provider down"); };
  await assert.rejects(launchSideChat(client, draftInput, options), /provider down/);
  assert.equal(cleaned, 2);
});

test("a late composer is still prefilled after the old 1.5 second deadline", async () => {
  const side = makeComposer();
  const ready = Date.now() + 1550;
  const client = {
    rpc: async () => draftResult,
    workspaceLayout: () => ({ open: () => undefined }),
    composers: () => Date.now() >= ready ? [side.composer] : [],
  } as unknown as PluginClientContext;
  assert.equal((await launchSideChat(client, draftInput)).prefilled, true);
  assert.equal(side.composer.prompt, "> first\n> second\n\n");
});

type Attachment = PluginComposer["attachments"][number];
function nativeQuoteClient(initial: Attachment[] = [], accept = true) {
  const attachments = [...initial];
  const writes: Attachment[] = [];
  const requests: Record<string, unknown>[] = [];
  const side = makeComposer("确认吗？");
  const client = {
    paseo: { agents: { ref: (id: string) => {
      assert.equal(id, "parent");
      return { address: { serverId: "host" } };
    } } },
    rpc: async (_contract: unknown, input: Record<string, unknown>) => {
      requests.push(input);
      return { ...draftResult, sideMeta: { structuredQuote: true } };
    },
    workspaceLayout: () => ({
      open: () => ({ tabId: "branch" }),
      get: () => ({ focusedTabId: "branch" }),
    }),
    composers: (selector: unknown) => {
      assert.deepEqual(selector, { agentId: "side" });
      return [{
        ...side.composer,
        attachments: [...attachments],
        addAttachment: (attachment: Attachment) => {
          writes.push(attachment);
          if (accept) attachments.push(attachment);
        },
      }];
    },
  } as unknown as PluginClientContext;
  return { client, attachments, writes, requests, side };
}

test("a selected tray excerpt becomes a native attachment, preserving typed text and unrelated drafts", async () => {
  const tray = new SelectionTray();
  const anchor = { messageId: "msg1", before: "private context", occurrence: 1 };
  tray.add({ agentId: "parent", text: "selected", markdownQuote: "> selected", anchor });
  tray.add({ agentId: "parent", text: "unselected", markdownQuote: "> unselected" });
  const batch = tray.packageWith(null, new Set([tray.list()[0]!.id]));
  const other = { sourceId: QUOTE_SOURCE, item: quoteItem("host", "parent", "other", [{ text: "existing" }]) };
  const { client, side, requests, writes, attachments } = nativeQuoteClient([other]);
  const ok = await applyExcerptBatch(client, tray, batch, {
    kind: "launch", mode: "ask", agentId: "parent", workspaceId: "w",
  });
  assert.equal(ok, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].structuredQuote, true);
  assert.equal(requests[0].deferPrompt, true);
  assert.equal("prefillMarkdown" in requests[0], false);
  assert.deepEqual(requests[0].selectedExcerpts, batch.excerpts);
  assert.deepEqual(batch.excerpts[0].anchor, anchor);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].sourceId, QUOTE_SOURCE);
  assert.equal(writes[0].item.text, "selected");
  assert.deepEqual(attachments, [other, writes[0]]);
  assert.equal(side.composer.prompt, "确认吗？");
  assert.deepEqual(side.inserted, []);
  assert.equal(side.focusedCount(), 1);
  assert.deepEqual(tray.list().map(e => e.text), ["unselected"]);
});

test("a direct selection keeps its source label but never sends the Markdown preview", async () => {
  const { client, side, writes, requests } = nativeQuoteClient();
  const result = await launchSideChat(client, {
    ...draftInput, structuredQuote: true, sourceLabel: "example.ts", prefillMarkdown: "> preview only",
  });
  assert.equal(result.prefilled, true);
  assert.equal("prefillMarkdown" in requests[0], false);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].item.text, "example.ts\nfirst\nsecond");
  assert.equal(side.composer.prompt, "确认吗？");
});

test("a restored quote is not attached a second time", async () => {
  const restored = { sourceId: QUOTE_SOURCE, item: quoteItem("host", "parent", "side", [{ text: draftInput.selectedText }]) };
  const { client, writes, attachments } = nativeQuoteClient([restored]);
  const result = await launchSideChat(client, { ...draftInput, structuredQuote: true });
  assert.equal(result.prefilled, true);
  assert.equal(writes.length, 0);
  assert.deepEqual(attachments, [restored]);
});

test("a removed quote is not reinserted or confirmed by an unrelated source with the same item ID", async () => {
  const unrelated = { sourceId: "other", item: quoteItem("host", "parent", "side", [{ text: "other" }]) };
  const { client, writes, side } = nativeQuoteClient([unrelated], false);
  const result = await launchSideChat(client, { ...draftInput, structuredQuote: true }, { composerTimeoutMs: 70 });
  assert.equal(result.prefilled, false);
  assert.equal(writes.length, 1);
  assert.equal(side.composer.prompt, "确认吗？");
});

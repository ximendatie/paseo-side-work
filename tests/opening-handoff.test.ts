import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import type { PluginClientContext, PluginComposer } from "@getpaseo/plugin/client";
import { launchSideChat } from "../client/actions.ts";
import { OpeningDraft } from "../client/opening-draft.ts";
import { QUOTE_SOURCE, quoteItem } from "../shared/branch-quote.ts";

const input = {
  parentAgentId: "parent", workspaceId: "workspace", mode: "work" as const,
  selectedText: "本机 Demo App 已加载新版", deferPrompt: true, structuredQuote: true,
};
const quote = {
  sourceId: QUOTE_SOURCE,
  item: quoteItem("host", "parent", "side", [{ text: input.selectedText }]),
};
const question = "🚀 确认吗？\n保留末尾空格  ";
const selection = { start: 3, end: 6 };
type Attachment = PluginComposer["attachments"][number];

function handoff(structuredQuote = true) {
  const draft = new OpeningDraft();
  draft.edit(question, selection.start, selection.end);
  const native = {
    opens: 0,
    prompt: "",
    attachments: [] as Attachment[],
    selection: undefined as typeof selection | undefined,
    onSelection: () => {},
  };
  const requests: unknown[] = [];
  const submits: {
    agentId: string; expected: string; open: boolean; prompt: string;
    selection?: typeof selection; attachments: Attachment[];
  }[] = [];
  let open = true;
  const preview = {
    draft,
    isOpen: () => open,
    close: () => { open = false; },
    submit(agentId: string, expected: string) {
      submits.push({
        agentId, expected, open, prompt: native.prompt, selection: native.selection,
        attachments: [...native.attachments],
      });
      return true;
    },
  };
  const client = {
    rpc: async (_contract: unknown, request: unknown) => {
      requests.push(request);
      return {
        agentId: "side", workspaceId: "workspace", placement: "beside", mode: "work",
        sideMeta: { structuredQuote },
      };
    },
    paseo: { agents: { ref: () => ({ address: { serverId: "host" } }) } },
    workspaceLayout: () => ({
      open(target: unknown) {
        assert.deepEqual(target, { panelId: "paseo/agent", params: { agentId: "side" } });
        native.opens++;
        return { tabId: "side-tab" };
      },
      get: () => ({ focusedTabId: "side-tab", panes: [] }),
    }),
    composers(selector: unknown) {
      assert.deepEqual(selector, { agentId: "side" });
      // Each read reflects the previous writes, never mutating a host snapshot.
      return [{
        prompt: native.prompt,
        attachments: [...native.attachments],
        setPrompt: (text: string) => { native.prompt = text; },
        addAttachment: (attachment: Attachment) => { native.attachments.push(attachment); },
        async focus(opts?: { selection: typeof selection }) {
          if (opts?.selection) {
            native.selection = opts.selection;
            native.onSelection();
          }
        },
      }];
    },
  } as unknown as PluginClientContext;
  const start = () => launchSideChat(client, input, { showPreview: () => preview, composerTimeoutMs: 250 });
  return { draft, native, preview, client, start, requests, submits };
}

test("handoff waits for composition, then restores the exact unqueued text and selection", async () => {
  const { draft, native, preview, start, submits } = handoff();
  draft.compose(true);
  draft.edit("que", 3, 3);
  const pending = start();
  await setImmediate();
  try {
    assert.equal(native.opens, 0);
    assert.equal(preview.isOpen(), true);
    draft.edit(question, selection.start, selection.end);
  } finally {
    draft.compose(false);
  }
  assert.equal((await pending).prefilled, true);
  assert.equal(native.opens, 1);
  assert.equal(native.prompt, question);
  assert.deepEqual(native.selection, selection);
  assert.deepEqual(native.attachments, [quote]);
  assert.deepEqual(submits, []);
  assert.equal(preview.isOpen(), false);
});

test("early confirmation submits once only after the native text and quote match", async () => {
  const { draft, start, requests, submits } = handoff();
  const pending = start();
  draft.queue();
  assert.equal((await pending).prefilled, true);
  assert.deepEqual(requests, [input]);
  assert.deepEqual(submits, [{
    agentId: "side", expected: question, open: true, prompt: question, selection, attachments: [quote],
  }]);
});

test("cancelling a queued send and removing the quote transfers just editable text", async () => {
  const { draft, start, native, submits } = handoff();
  const pending = start();
  draft.queue();
  draft.cancelSend();
  draft.removeQuote();
  assert.equal((await pending).prefilled, true);
  assert.equal(native.prompt, question);
  assert.deepEqual(native.attachments, []);
  assert.deepEqual(submits, []);
});

test("dismissing the preview during creation prevents both opening and submitting", async () => {
  const { draft, start, preview, native, submits } = handoff();
  draft.queue();
  const pending = start();
  preview.close();
  assert.equal((await pending).prefilled, false);
  assert.equal(native.opens, 0);
  assert.deepEqual(submits, []);
});

test("a creation failure leaves the full draft visible and cancels the queued send", async () => {
  const { client, draft, start, preview, native, submits } = handoff();
  client.rpc = async () => { throw new Error("provider unavailable"); };
  draft.queue();
  await assert.rejects(start(), /provider unavailable/);
  assert.equal(preview.isOpen(), true);
  assert.equal(draft.getSnapshot().text, question);
  assert.equal(draft.getSnapshot().quoted, true);
  assert.equal(draft.getSnapshot().failed, true);
  assert.equal(draft.getSnapshot().queued, false);
  assert.equal(native.opens, 0);
  assert.deepEqual(submits, []);
});

test("a restored native draft keeps both inputs and requires a new confirmation", async () => {
  const { draft, start, native, submits } = handoff();
  native.prompt = "原生草稿";
  draft.queue();
  assert.equal((await start()).prefilled, true);
  assert.equal(native.prompt, question + "原生草稿");
  assert.deepEqual(native.attachments, [quote]);
  assert.deepEqual(submits, []);
});

test("a queued message retaining its quote cannot send without native quote support", async () => {
  const { draft, start, submits } = handoff(false);
  draft.queue();
  await start();
  assert.deepEqual(submits, []);
});

for (const change of ["changed text", "removed quote", "cancelled send", "closed preview"]) {
  test(`handoff rechecks before submitting after focus — ${change}`, async () => {
    const { draft, start, preview, native, submits } = handoff();
    draft.queue();
    native.onSelection = () => {
      if (change === "changed text") native.prompt += "追加";
      if (change === "removed quote") native.attachments.length = 0;
      if (change === "cancelled send") draft.cancelSend();
      if (change === "closed preview") preview.close();
    };
    await start();
    assert.deepEqual(native.selection, selection);
    assert.deepEqual(submits, []);
  });
}

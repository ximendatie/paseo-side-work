import assert from "node:assert/strict";
import test from "node:test";
import { PluginAttachmentItemSchema, type PluginAttachmentItem } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contributeServer from "../index.server.ts";
import { parseSideChatMetadata, QUOTE_IDS_KEY } from "../shared/contracts.ts";
import { quoteItem, searchBranchQuote } from "../shared/branch-quote.ts";

const origins = [
  { text: "first\nline", anchor: { messageId: "private-id", before: "private-left", after: "private-right" } },
  { text: "second", sourceLabel: "src/example.ts" },
];

test("attachment sends only the ordered selection and source labels, with a safe parent link", () => {
  const item = quoteItem("one/two", "parent?#", "side", origins);
  assert.deepEqual(PluginAttachmentItemSchema.parse(item), item);
  assert.equal(item.url, "paseo://h/one%2Ftwo/agent/parent%3F%23");
  assert.equal(item.text, "first\nline\n\nsrc/example.ts\nsecond");
  assert.doesNotMatch(JSON.stringify(item), /private-/);
  assert.match(item.title, /^first line\s+\+1$/);
  assert.equal(quoteItem("one/two", "parent?#", "side", origins).id, item.id);
  assert.notEqual(quoteItem("one/two", "parent?#", "other", origins).id, item.id);
});

test("a compact, Unicode-safe title leaves the full selected content intact", () => {
  const text = "a".repeat(50) + "🚀\n" + "b".repeat(4096);
  const item = quoteItem("host", "parent", "side", [{ text }]);
  assert.ok(item.title.length <= 52);
  assert.match(item.title, /…$/);
  assert.ok(item.title.isWellFormed());
  assert.equal(item.text, text);
});

test("attachment lookup requires a specific branch and ignores archived or ordinary chats", async () => {
  type Lookup = (input: { query: string }, ctx: unknown) => Promise<{ items: PluginAttachmentItem[] }>;
  let lookup!: Lookup;
  const stop = contributeServer({
    registerSettings: () => ({ read: async () => ({ status: "invalid" }), subscribe: () => () => {} }),
    addHook: () => () => {},
    handle: (rpc: unknown, handler: Lookup) => { if (rpc === searchBranchQuote) lookup = handler; },
  } as unknown as PluginServerContext);
  const id = "12345678-1234-1234-1234-0123456789ab";
  const seen: string[] = [];
  const meta = {
    version: 1, role: "side-chat", mode: "work", workspaceId: "w", parentAgentId: "parent",
    createdAt: new Date(0).toISOString(), origins, structuredQuote: true,
  };
  let agent: { archivedAt?: string; metadata: Record<string, unknown> } = { metadata: { "side-work": meta } };
  const ctx = { paseo: { agents: { ref: (agentId: string) => {
    seen.push(agentId);
    return { address: { serverId: "host" }, refresh: async () => ({ agent }) };
  } } } };
  try {
    for (const query of ["", "   ", "first", "12345678"]) {
      assert.deepEqual(await lookup({ query }, ctx), { items: [] });
    }
    assert.deepEqual(seen, []);
    assert.deepEqual(await lookup({ query: `paseo://h/host/agent/${id}` }, ctx), {
      items: [quoteItem("host", "parent", id, origins)],
    });
    assert.deepEqual(seen, [id]);
    assert.deepEqual(await lookup({ query: `paseo://h/other/agent/${id}` }, ctx), { items: [] });
    assert.deepEqual(await lookup({ query: `https://example.invalid/${id}` }, ctx), { items: [] });
    agent.archivedAt = new Date().toISOString();
    assert.deepEqual(await lookup({ query: id }, ctx), { items: [] });
    agent = { metadata: {} };
    assert.deepEqual(await lookup({ query: id }, ctx), { items: [] });
  } finally {
    stop();
  }
});

test("replaying a branch only restores messages observed with an actual resource", () => {
  const meta = {
    version: 1, role: "side-chat", mode: "ask", workspaceId: "w", parentAgentId: "parent",
    createdAt: new Date(0).toISOString(), origins, structuredQuote: true,
  };
  const stored = { "side-work": meta };
  assert.equal(parseSideChatMetadata(stored)?.quotedMessageIds, undefined);
  const patch = { [QUOTE_IDS_KEY]: ["request", null, "", 4] };
  assert.deepEqual(parseSideChatMetadata({ ...stored, ...patch })?.quotedMessageIds, ["request"]);
  assert.equal(parseSideChatMetadata({ "side-work": { ...meta, structuredQuote: false }, ...patch })?.quotedMessageIds, undefined);
  assert.equal(parseSideChatMetadata(patch), null);
});

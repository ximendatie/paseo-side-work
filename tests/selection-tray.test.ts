import { applyExcerptBatch } from "../client/actions.ts";
import type { PluginClientContext } from "@getpaseo/plugin/client";

import assert from "node:assert/strict";
import test from "node:test";
import { MAX_TRAY_ITEMS, SelectionTray } from "../client/selection-tray.ts";

const address = { serverId: "s1", agentId: "a1" };
const clip = (text: string) => ({ agentId: "a1", text, markdownQuote: "> " + text });
function makeStorage() {
  const entries = new Map<string, string>();
  return {
    entries,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  };
}

test("only a changed snapshot notifies the pill and entries stay stable on reorder", () => {
  const tray = new SelectionTray(address);
  let calls = 0;
  const off = tray.subscribe(() => { calls++; });
  tray.add(clip("a"));
  const initial = tray.list();
  const first = initial[0]!.id;
  tray.add(clip(" a "));
  tray.move(first, -1);
  tray.move("missing", 1);
  assert.equal(initial, tray.list());
  tray.add(clip("b"));
  tray.move(first, 1);
  assert.deepEqual(tray.list().map(item => item.text), ["b", "a"]);
  assert.equal(initial.length, 1);
  assert.equal(calls, 3);
  off();
  tray.remove(first);
  assert.equal(calls, 3);
  assert.equal(tray.size, 1);
});

test("selected batch keeps display order, skips duplicates and preserves later additions", () => {
  const tray = new SelectionTray();
  for (const name of ["a", "b", "c"]) tray.add(clip(name));
  const [a, , c] = tray.list();
  tray.move(c.id, -1);
  tray.move(c.id, -1);
  const batch = tray.packageWith(clip("a"), new Set([a.id, c.id]));
  assert.deepEqual(batch.excerpts.map(e => e.text), ["c", "a"]);
  assert.equal(batch.combinedMarkdown, "**Excerpt 1**\n> c\n\n**Excerpt 2**\n> a");
  tray.add(clip("d"));
  tray.remove(...batch.ids);
  assert.deepEqual(tray.list().map(item => item.text), ["b", "d"]);
});

test("window storage restores order, isolates hosts and agents and forgets deleted excerpts", () => {
  const storage = makeStorage();
  const tray = new SelectionTray(address, storage);
  tray.add(clip("hello"));
  tray.add(clip("world"));
  tray.move(tray.list()[1]!.id, -1);
  assert.equal(tray.add({ ...clip("private"), agentId: "a2" }).added, false);
  assert.equal(new SelectionTray({ ...address, agentId: "a2" }, storage).size, 0);
  assert.equal(new SelectionTray({ ...address, serverId: "s2" }, storage).size, 0);
  const restored = new SelectionTray(address, storage);
  assert.deepEqual(restored.list().map(item => item.text), ["world", "hello"]);
  restored.clear();
  assert.equal(storage.entries.size, 0);
});

test("storage failures do not block use and a full tray never drops old selections", () => {
  const fail = () => { throw new Error("blocked"); };
  const tray = new SelectionTray(address, { getItem: fail, setItem: fail, removeItem: fail });
  for (let i = 0; i < MAX_TRAY_ITEMS; i++) tray.add(clip(String(i)));
  assert.ok(tray.add(clip("overflow")).full);
  assert.equal(tray.list()[0]?.text, "0");
  tray.clear();
  assert.equal(tray.size, 0);
});

test("only explicit copy writes the ordered selection, preserving all excerpts even on failure", async () => {
  const client = {} as PluginClientContext;
  const tray = new SelectionTray(address);
  const clipboard: string[] = [];
  tray.add(clip("a"));
  tray.add(clip("b"));
  const batch = tray.packageWith(null, new Set([tray.list()[1]!.id]));
  await applyExcerptBatch(client, tray, batch, {
    kind: "copy", copyText: async (text) => { clipboard.push(text); },
  });
  assert.deepEqual(clipboard, ["> b"]);
  await assert.rejects(applyExcerptBatch(client, tray, batch, {
    kind: "copy", copyText: async () => { throw new Error("denied"); },
  }), /denied/);
  assert.equal(tray.size, 2);
});

test("sending a selection removes only successful input, never a later addition", async () => {
  const tray = new SelectionTray(address);
  tray.add(clip("one"));
  tray.add(clip("two"));
  const batch = tray.packageWith(null);
  const action = { kind: "launch", mode: "ask", workspaceId: "w", agentId: "a1", question: "why?" } as const;
  const client = {
    rpc: async () => { throw new Error("offline"); },
    workspaceLayout: () => ({ open() {} }),
  } as unknown as PluginClientContext;
  await assert.rejects(applyExcerptBatch(client, tray, batch, action), /offline/);
  assert.equal(tray.size, 2);
  client.rpc = async (_, input) => {
    assert.equal(input.parentAgentId, "a1");
    assert.equal(input.mode, "ask");
    assert.equal(input.question, "why?");
    assert.deepEqual(input.selectedExcerpts.map(item => item.text), ["one", "two"]);
    tray.add(clip("later"));
    return { workspaceId: "w", agentId: "new", placement: "beside" };
  };
  await applyExcerptBatch(client, tray, batch, action);
  assert.deepEqual(tray.list().map(item => item.text), ["later"]);
});

test("quote appends to a selected draft in the owning composer, then removes only used clips", async () => {
  let draft = "preserve me";
  const tray = new SelectionTray(address);
  tray.add(clip("one"));
  tray.add(clip("two"));
  const client = {
    composers(selector: unknown) {
      assert.deepEqual(selector, { agentId: "a1" });
      return [{
        prompt: draft,
        insertText: () => assert.fail("a stale selection would be overwritten"),
        setPrompt: (text: string) => { draft = text; },
        focus: async () => {},
      }];
    },
  } as unknown as PluginClientContext;
  const batch = tray.packageWith(null, new Set([tray.list()[1]!.id]));
  await applyExcerptBatch(client, tray, batch, { kind: "quote", agentId: "a1" });
  assert.equal(draft, "preserve me\n\n> two\n\n");
  assert.deepEqual(tray.list().map(item => item.text), ["one"]);
});

test("a lost composer write preserves the whole collection and never overwrites subsequent typing", async () => {
  const tray = new SelectionTray(address);
  tray.add(clip("first"));
  tray.add(clip("second"));
  let prompt = "";
  let writes = 0;
  let preview = "";
  const client = {
    rpc: async () => ({ workspaceId: "w", agentId: "side", mode: "work", placement: "beside" }),
    workspaceLayout: () => ({ open: () => undefined }),
    composers(selector: unknown) {
      assert.deepEqual(selector, { agentId: "side" });
      return [{ prompt, focus: async () => {}, setPrompt: () => { writes++; prompt = "new typing"; } }];
    },
  } as unknown as PluginClientContext;
  const ok = await applyExcerptBatch(client, tray, tray.packageWith(null), {
    kind: "launch", mode: "work", agentId: "a1", workspaceId: "w",
    onSideChatCreated: (_id, _workspaceId, meta) => { preview = meta.selectedExcerpt!; },
  });
  assert.equal(preview, "1. first\n\n2. second");
  assert.equal(ok, false);
  assert.equal(prompt, "new typing");
  assert.equal(writes, 1);
  assert.equal(tray.size, 2);
});

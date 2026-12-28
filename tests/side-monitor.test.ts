import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { installSideMonitor } from "../server/side-monitor.ts";
import { sideNotices, type SideNotice } from "../shared/contracts.ts";
import { DEFAULT_SIDE_WORK_SETTINGS } from "../shared/settings.ts";

function tool(filePath: string, type = "edit", status = "completed") {
  return { type: "tool_call", detail: { type, filePath }, status, name: type, callId: "1", error: null };
}

function harness(provider = "codex", mode = "work") {
  const settings = { ...DEFAULT_SIDE_WORK_SETTINGS };
  const controller = new AbortController();
  const events: SideNotice[] = [];
  const hooks = new Map<string, Function>();
  const streams = new Map<string, Function>();
  const history = new Map<string, unknown[]>();
  const parent = { id: "p", workspaceId: "w", cwd: "/repo", activeTurn: { turnId: "parent-turn" } };
  const side = {
    id: "s", workspaceId: "w", parentAgentId: "p", provider, cwd: "/repo", title: "Fix tests",
    metadata: { "side-work": {
      version: 1, role: "side-chat", workspaceId: "w", parentAgentId: "p", mode, createdAt: "today",
    } },
  };
  const paseo = { agents: { ref: (id: string) => ({
    refresh: async () => ({ agent: parent }),
    timeline: {
      subscribe: (fn: Function) => {
        streams.set(id, fn);
        return Object.assign(() => streams.delete(id), { ready: Promise.resolve() });
      },
      refetch: async () => ({ agent: parent, entries: history.get(id) ?? [] }),
    },
  }) } };
  const server = {
    handle(contract: typeof sideNotices, fn: Function) {
      assert.equal(contract, sideNotices);
      fn({}, { signal: controller.signal, push: async (event: unknown) => events.push(contract.event.parse(event)) });
    },
    addHook(name: string, fn: Function) {
      hooks.set(name, fn);
      return () => hooks.delete(name);
    },
  } as unknown as PluginServerContext;
  const dispose = installSideMonitor(server, () => settings);
  const invoke = (name: string, payload: object) => hooks.get(name)!({ agent: side, ...payload }, { paseo });
  return {
    events, settings, streams, hooks, history, parent, side, dispose, controller, invoke,
    async start(turnId: string | null = "t") {
      await invoke("agent.turn.before", { turnId });
      await flush();
    },
    end: (kind = "completed", turnId: string | null = "t") =>
      invoke("agent.turn.after", { turnId, outcome: { kind } }),
    write: (id: string, item: unknown, turnId = id === "s" ? "t" : "parent-turn") =>
      streams.get(id)!({ event: { type: "timeline", item, provider, turnId } }),
  };
}

for (const provider of ["claude", "codex", "gemini", "opencode"]) {
  test(provider + " normalized timeline: one conflict per file and one completion per turn", async () => {
    const h = harness(provider);
    await h.start();
    h.write("p", tool("src/../src/app.ts"));
    h.write("s", tool("/repo/src/app.ts", "write"));
    h.write("s", tool("src/app.ts"));
    h.write("s", tool("b.ts"));
    h.write("p", tool("b.ts"));
    await h.end();
    await h.end();
    const target = { workspaceId: "w", parentAgentId: "p", sideAgentId: "s" };
    assert.deepEqual(h.events, [
      { ...target, kind: "conflict", path: "src/app.ts", count: 1 },
      { ...target, kind: "conflict", path: "b.ts", count: 2 },
      { ...target, kind: "completed", title: "Fix tests" },
    ]);
    assert.equal(h.streams.size, 0);
    h.dispose();
    assert.equal(h.hooks.size, 0);
  });
}

test("old fork history, reads, failed calls and outside paths cannot trigger alerts", async () => {
  const h = harness();
  h.history.set("s", [{ turnId: "old", item: tool("x") }]);
  h.history.set("p", [{ turnId: "parent-turn", item: tool("x") }]);
  await h.start();
  for (const status of ["running", "failed", "canceled"]) h.write("s", tool("x", "edit", status));
  for (const type of ["read", "shell", "search"]) h.write("s", tool("x", type));
  for (const path of ["/repo-other/x", "../x", " "]) {
    h.write("p", tool(path));
    h.write("s", tool(path));
  }
  h.write("s", tool("x"), "stale");
  assert.deepEqual(h.events, []);
  h.write("s", tool("x"));
  assert.equal(h.events.length, 1);
  h.dispose();
  assert.equal(h.streams.size, 0);
});

test("skip other worktrees, other workspaces and disabled monitoring", async () => {
  const h = harness();
  h.parent.cwd = "/repo-wt";
  await h.start();
  assert.equal(h.streams.size, 0);
  h.parent.cwd = "/repo";
  h.parent.workspaceId = "other";
  await h.start("t2");
  assert.equal(h.streams.size, 0);
  h.parent.workspaceId = "w";
  h.settings.warnOnConflict = false;
  await h.start("t3");
  assert.equal(h.streams.size, 0);
  h.settings.notifyOnCompletion = false;
  await h.end("completed", "t3");
  assert.deepEqual(h.events, []);
  h.dispose();
});

test("ask mode never watches files and only successful replies notify", async () => {
  const h = harness("claude", "ask");
  for (const kind of ["failed", "canceled", "completed"]) {
    await h.start(null);
    assert.equal(h.streams.size, 0);
    await h.end(kind, null);
  }
  assert.deepEqual(h.events.map(e => e.kind), ["completed"]);
  h.controller.abort();
  await h.start();
  await h.end();
  assert.equal(h.events.length, 1);
  h.dispose();
});

test("late completion, rewind and archival cannot contaminate a later turn", async () => {
  const h = harness();
  await h.start("old");
  h.write("p", tool("x"));
  await h.start();
  await h.end("completed", "old");
  h.write("s", tool("x"));
  h.streams.get("s")!({ event: { type: "rewind" } });
  h.write("p", tool("x"));
  await h.invoke("agent.archive.after", { agent: h.parent });
  await h.end();
  assert.deepEqual(h.events, []);
  assert.equal(h.streams.size, 0);
  h.dispose();
});

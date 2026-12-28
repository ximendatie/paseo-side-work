import assert from "node:assert/strict";
import test from "node:test";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { installSideNotices } from "../client/side-notices.ts";
import { sideNotices, type SideNotice } from "../shared/contracts.ts";

const target = { sideAgentId: "s", workspaceId: "w", parentAgentId: "p" };
const ready = { ...target, kind: "completed", title: "[Side] Fix tests" } as const;
const overlap = { ...target, kind: "conflict", path: "src/index.ts", count: 1 } as const;

function clientHarness() {
  const pills = new Map<string, any>();
  const opens: unknown[] = [];
  let released = false;
  let send!: (event: SideNotice) => void;
  const client = {
    subscribe(contract: unknown, _: unknown, handler: typeof send) {
      assert.equal(contract, sideNotices);
      send = handler;
      return Object.assign(() => { released = true; }, { ready: Promise.resolve() });
    },
    addComposerPill(pill: any) {
      pills.set(pill.id, pill);
      return {
        update: (patch: object) => Object.assign(pill.button, patch),
        remove: () => pills.delete(pill.id),
      };
    },
    workspaceLayout: (workspaceId: string) => ({
      open: (...args: unknown[]) => opens.push([workspaceId, ...args]),
    }),
  } as unknown as PluginClientContext;
  const handle = installSideNotices(client);
  return { handle, send, pills, opens, released: () => released };
}

test("completion stays in parent composer and opens native beside panel only on click", () => {
  const h = clientHarness();
  h.send(ready);
  const pill = h.pills.get("side-notice-s");
  assert.equal(pill.agentId, "p");
  assert.equal(pill.workspaceId, "w");
  assert.equal(h.opens.length, 0);
  for (const locale of ["en", "zh-CN"]) {
    const runtime = new PluginTranslationRuntime({ getLocale: () => locale, subscribe: () => () => {} });
    assert.equal(runtime.resolve(pill.button.label), locale === "en" ? "Reply ready · Fix tests" : "侧边已回复 · Fix tests");
    runtime.dispose();
  }
  pill.button.behavior.onPress();
  assert.deepEqual(h.opens, [["w", { panelId: "paseo/agent", params: { agentId: "s" } }, { placement: { type: "beside" } }]]);
  assert.equal(h.pills.size, 0);
  h.handle.dispose();
});

test("a warning survives completion, coalesces paths, and expires independently of other chats", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = clientHarness();
  h.send(overlap);
  h.send({ ...overlap, path: "b.ts", count: 2 });
  h.send(ready);
  h.send({ ...ready, sideAgentId: "s2" });
  assert.equal(h.pills.size, 2);
  const runtime = new PluginTranslationRuntime({ getLocale: () => "zh-CN", subscribe: () => () => {} });
  const button = h.pills.get("side-notice-s").button;
  assert.equal(button.icon, "TriangleAlert");
  assert.match(runtime.resolve(button.label), /2 个文件 · b.ts/);
  t.mock.timers.tick(12_000);
  assert.deepEqual([...h.pills.keys()], ["side-notice-s"]);
  t.mock.timers.tick(18_000);
  assert.equal(h.pills.size, 0);
  runtime.dispose();
  h.handle.dispose();
});

test("dismissal and plugin disposal remove timers and ignore late delivery", () => {
  const h = clientHarness();
  h.send(ready);
  h.handle.dismiss("s");
  assert.equal(h.pills.size, 0);
  h.send(overlap);
  h.handle.dispose();
  h.send(ready);
  assert.equal(h.pills.size, 0);
  assert.equal(h.released(), true);
});

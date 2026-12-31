import assert from "node:assert/strict";
import test from "node:test";
import { findTextAnchor, makeTextAnchor } from "../client/text-anchor.ts";

test("resolves soft wraps and invisible separators back to DOM UTF-16 offsets", () => {
  const original = "📍 本机 Demo App 已加载新版，待发布";
  const text = "Demo App 已加载新版";
  const start = original.indexOf(text);
  const anchor = makeTextAnchor("msg-1", original, start, start + text.length);
  assert.equal(anchor.messageId, "msg-1");
  assert.equal(anchor.occurrence, 0);
  const left = "📍 本机 \u200b ";
  const selected = "Demo\u00a0App\r\n已加载\u2060新版";
  const raw = left + selected + "  ，待发布";
  assert.deepEqual(findTextAnchor(raw, { text, anchor }), {
    start: left.length, end: left.length + selected.length,
  });
  assert.equal(findTextAnchor(raw, { text: " \u200b " }), null);
});

test("context beats a stale ordinal when an earlier copy appears", () => {
  const raw = "左侧：确认吗？右侧：确认吗？继续";
  const text = "确认吗？";
  const start = raw.lastIndexOf(text);
  const anchor = makeTextAnchor("m", raw, start, start + text.length);
  assert.equal(anchor.occurrence, 1);
  const updated = "确认吗？" + raw;
  assert.deepEqual(findTextAnchor(updated, { text, anchor }), {
    start: updated.lastIndexOf(text), end: updated.lastIndexOf(text) + text.length,
  });
  assert.equal(findTextAnchor("其他：确认吗？已结束", { text, anchor }), null);
});

test("ambiguous old links fail closed, explicit ordinals count overlapping matches", () => {
  assert.equal(findTextAnchor("banana", { text: "ana" }), null);
  assert.equal(findTextAnchor("banana", { text: "ana", anchor: { occurrence: 2 } }), null);
  assert.equal(findTextAnchor("hello", { text: "hello", anchor: { occurrence: 1 } }), null);
  const anchor = makeTextAnchor(undefined, "banana", 3, 6);
  assert.equal(anchor.occurrence, 1);
  assert.deepEqual(findTextAnchor("banana", { text: "ana", anchor: { occurrence: 1 } }), {
    start: 3, end: 6,
  });
  const raw = "aa".repeat(40);
  assert.deepEqual(findTextAnchor(raw, { text: "aa", anchor: makeTextAnchor("m", raw, 44, 46) }), {
    start: 44, end: 46,
  });
});

test("only a missing literal ellipsis enables prefix matching for truncated previews", () => {
  const text = "已加载…";
  assert.deepEqual(findTextAnchor("已加载本地版本。已加载…", { text }), { start: 8, end: 12 });
  const raw = "进度：已加载本地版本。下一步";
  const anchor = makeTextAnchor("a", raw, 3, raw.indexOf("。"));
  assert.deepEqual(findTextAnchor(raw, { text, anchor }), { start: 3, end: 6 });
  assert.equal(findTextAnchor("已加载甲。已加载乙。", { text }), null);
  assert.equal(findTextAnchor("已加载甲", { text: "…" }), null);
});

test("stored neighbours are short and do not cut surrogate pairs", () => {
  const raw = "🚀" + "a".repeat(15) + "xyz" + "b".repeat(15) + "🚀";
  const anchor = makeTextAnchor("m", raw, 17, 20);
  assert.equal(anchor.before, "a".repeat(15));
  assert.equal(anchor.after, "b".repeat(15));
  assert.deepEqual(findTextAnchor(raw, { text: "xyz", anchor }), { start: 17, end: 20 });
});

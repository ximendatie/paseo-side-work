import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";
import { OpeningDraft } from "../client/opening-draft.ts";

test("a quote alone or whitespace does not queue a message", () => {
  const draft = new OpeningDraft();
  assert.equal(draft.getSnapshot().quoted, true);
  for (const text of ["", " \n\t", "\u3000\u00a0"]) {
    draft.edit(text, text.length, text.length);
    draft.queue();
    assert.equal(draft.getSnapshot().queued, false);
    assert.equal(draft.getSnapshot().text, text);
  }
});

test("confirming an IME candidate does not queue the unfinished question", () => {
  const draft = new OpeningDraft();
  draft.compose(true);
  draft.edit("确认ma", 4, 4);
  draft.queue();
  assert.equal(draft.getSnapshot().composing, true);
  assert.equal(draft.getSnapshot().queued, false);
  draft.edit("确认吗", 3, 3);
  draft.compose(false);
  assert.equal(draft.getSnapshot().queued, false);
  draft.queue();
  assert.equal(draft.getSnapshot().queued, true);
  assert.equal(draft.getSnapshot().text, "确认吗");
});

test("a queued draft freezes its text and quote until the send is cancelled", () => {
  const draft = new OpeningDraft();
  draft.edit("确认吗？", 2, 3);
  draft.queue();
  draft.edit("改写", 2, 2);
  draft.select(0, 0);
  draft.removeQuote();
  assert.equal(draft.getSnapshot().queued, true);
  assert.equal(draft.getSnapshot().text, "确认吗？");
  assert.deepEqual(draft.getSnapshot().selection, { start: 2, end: 3 });
  assert.equal(draft.getSnapshot().quoted, true);

  draft.cancelSend();
  assert.equal(draft.getSnapshot().queued, false);
  assert.equal(draft.getSnapshot().text, "确认吗？");
  assert.equal(draft.getSnapshot().quoted, true);
  draft.edit("改写", 2, 2);
  draft.removeQuote();
  assert.equal(draft.getSnapshot().text, "改写");
  assert.equal(draft.getSnapshot().quoted, false);
});

test("edit and select clamp both endpoints to the draft's UTF-16 length", () => {
  const draft = new OpeningDraft();
  draft.edit("🚀好", -1, 100);
  assert.deepEqual(draft.getSnapshot().selection, { start: 0, end: 3 });
  draft.select(-4, -1);
  assert.deepEqual(draft.getSnapshot().selection, { start: 0, end: 0 });
  draft.select(45, 50);
  assert.deepEqual(draft.getSnapshot().selection, { start: 3, end: 3 });
  draft.select(2, 3);
  assert.deepEqual(draft.getSnapshot().selection, { start: 2, end: 3 });
  draft.select(2, 1);
  assert.deepEqual(draft.getSnapshot().selection, { start: 2, end: 2 });
  draft.edit("好", 2, 3);
  assert.deepEqual(draft.getSnapshot().selection, { start: 1, end: 1 });
});

for (const event of ["composition ends", "the panel closes"] as const) {
  test(`settle waits for IME input while open and returns when ${event}`, { timeout: 1500 }, async t => {
    const draft = new OpeningDraft();
    let open = true;
    t.after(() => { open = false; draft.compose(false); });
    draft.compose(true);
    let settled = false;
    const pending = draft.settle(() => open).then(() => { settled = true; });
    // Outlast the normal typing debounce so only the active IME holds the draft.
    await wait(220);
    assert.equal(settled, false);
    if (event === "composition ends") draft.compose(false);
    else open = false;
    await pending;
    assert.equal(settled, true);
  });
}

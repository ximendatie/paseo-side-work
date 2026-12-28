import assert from "node:assert/strict";
import test from "node:test";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import {
  buildContextFromTimeline,
  buildMergeBackMarkdown,
  buildSideInitialPrompt,
  buildSideSystemPrompt,
  buildSideTitle,
  formatToolCallItem,
} from "../server/context-builder.ts";
import {
  parseSideChatFromAgent,
  parseSideChatMetadata,
  SIDE_METADATA_KEY,
} from "../shared/contracts.ts";

test("buildContextFromTimeline retains messages and tool call summaries within budget", () => {
  const items: AgentTimelineItem[] = [
    { type: "user_message", text: "Help me refactor auth middleware." },
    {
      type: "tool_call",
      callId: "c1",
      name: "read_file",
      status: "completed",
      error: null,
      detail: { type: "unknown", input: { path: "src/auth.ts" }, output: "export function verify() {}" },
    },
    { type: "assistant_message", text: "I inspected src/auth.ts and found token parsing issues." },
    { type: "todo", items: [{ text: "Fix JWT expiry check", completed: false }] },
  ];

  const built = buildContextFromTimeline(items, {
    maxContextChars: 4000,
    includeToolCalls: true,
  });

  assert.equal(built.stats.includedMessages, 2);
  assert.equal(built.stats.includedToolCalls, 1);
  assert.equal(built.stats.truncated, false);
  assert.match(built.transcript, /Tool:read_file \(completed\)/);
  assert.match(built.transcript, /src\/auth\.ts/);
  assert.match(built.transcript, /\[Todos\] \[ \] Fix JWT expiry check/);
});

test("buildContextFromTimeline truncates oldest entries first when exceeding budget", () => {
  const items: AgentTimelineItem[] = [
    { type: "user_message", text: "OLD_MSG " + "a".repeat(300) },
    { type: "assistant_message", text: "MID_MSG " + "b".repeat(300) },
    { type: "user_message", text: "LATEST_MSG focus here" },
  ];

  const built = buildContextFromTimeline(items, {
    maxContextChars: 400,
    includeToolCalls: false,
  });

  assert.equal(built.stats.truncated, true);
  assert.match(built.transcript, /LATEST_MSG/);
  assert.doesNotMatch(built.transcript, /OLD_MSG/);
});

test("buildSideSystemPrompt enforces mode-specific guardrails and selected excerpt", () => {
  const askPrompt = buildSideSystemPrompt({
    mode: "ask",
    parentTitle: "Auth refactor",
    selectedText: "const ttl = 3600;",
    sourceLabel: "src/auth.ts",
    transcript: "User: check ttl",
  });
  assert.match(askPrompt, /READ-ONLY Side Chat/);
  assert.match(askPrompt, /const ttl = 3600;/);
  assert.match(askPrompt, /src\/auth\.ts/);

  const workPrompt = buildSideSystemPrompt({
    mode: "work",
    selectedText: "Fix retry loop",
    transcript: "",
  });
  assert.match(workPrompt, /NEVER revert or touch unrelated uncommitted changes/);
});

test("buildSideInitialPrompt and buildSideTitle format excerpt and question cleanly", () => {
  const prompt = buildSideInitialPrompt({
    mode: "work",
    selectedText: "line 1\nline 2",
    question: "Add unit tests for this",
  });
  assert.ok(prompt);
  assert.match(prompt, /> line 1\n> line 2/);
  assert.match(prompt, /Add unit tests for this/);

  assert.equal(buildSideTitle({ mode: "ask", question: "Why did CI fail?" }), "[Ask] Why did CI fail?");
  assert.equal(buildSideTitle({ mode: "work", selectedText: "Refactor cache" }), "[Side] Refactor cache");
});

test("buildMergeBackMarkdown extracts latest assistant conclusion and tool actions", () => {
  const items: AgentTimelineItem[] = [
    { type: "user_message", text: "Check why Redis times out" },
    {
      type: "tool_call",
      callId: "c2",
      name: "shell",
      status: "completed",
      error: null,
      detail: { type: "unknown", input: { command: "rg timeout src/" }, output: "src/redis.ts:42" },
    },
    { type: "assistant_message", text: "Root cause: socketTimeout was 50ms instead of 5000ms in src/redis.ts:42." },
  ];

  const merged = buildMergeBackMarkdown({
    sideTitle: "[Side] Redis timeout",
    mode: "work",
    selectedExcerpt: "Redis ETIMEDOUT",
    items,
  });

  assert.equal(merged.assistantTurns, 1);
  assert.equal(merged.toolCalls, 1);
  assert.match(merged.summaryMarkdown, /Merged from Side Chat/);
  assert.match(merged.summaryMarkdown, /socketTimeout was 50ms/);
  assert.match(merged.summaryMarkdown, /Tool:shell/);
});

test("parseSideChatMetadata validates valid side-work metadata and rejects invalid payloads", () => {
  const valid = parseSideChatMetadata({
    [SIDE_METADATA_KEY]: {
      version: 1,
      role: "side-chat",
      parentAgentId: "agent_1",
      workspaceId: "ws_1",
      mode: "work",
      createdAt: "2026-12-27T06:00:00.000Z",
    },
  });
  assert.ok(valid);
  assert.equal(valid.parentAgentId, "agent_1");
  assert.equal(valid.mode, "work");

  assert.equal(parseSideChatMetadata({ [SIDE_METADATA_KEY]: { role: "other" } }), null);
  assert.equal(parseSideChatMetadata(null), null);
});

test("formatToolCallItem formats typed Paseo ToolCallDetail variants with high signal", () => {
  const shellLine = formatToolCallItem({
    type: "tool_call",
    callId: "c-shell",
    name: "shell",
    status: "completed",
    error: null,
    detail: {
      type: "shell",
      command: "npm test",
      exitCode: 1,
      output: "AssertionError: expected 200",
    },
  });
  assert.match(shellLine, /cmd=npm test/);
  assert.match(shellLine, /exit=1/);
  assert.match(shellLine, /out: AssertionError/);

  const readLine = formatToolCallItem({
    type: "tool_call",
    callId: "c-read",
    name: "read",
    status: "completed",
    error: null,
    detail: {
      type: "read",
      filePath: "src/server.ts",
      offset: 40,
      limit: 60,
    },
  });
  assert.match(readLine, /file=src\/server\.ts:40\+60/);

  const searchLine = formatToolCallItem({
    type: "tool_call",
    callId: "c-search",
    name: "grep",
    status: "completed",
    error: null,
    detail: {
      type: "search",
      query: "createSession",
      numMatches: 14,
    },
  });
  assert.match(searchLine, /query=createSession/);
  assert.match(searchLine, /matches=14/);

  const unknownLine = formatToolCallItem({
    type: "tool_call",
    callId: "c-unk",
    name: "custom_tool",
    status: "completed",
    error: null,
    detail: {
      type: "unknown",
      input: { query: "foo" },
      output: "bar",
    },
  });
  assert.match(unknownLine, /in: query=foo/);
  assert.match(unknownLine, /out: bar/);
  assert.doesNotMatch(unknownLine, /"type":"unknown"/);
});

test("parseSideChatFromAgent falls back to labels when metadata is absent", () => {
  const fromLabels = parseSideChatFromAgent({
    workspaceId: "ws_1",
    createdAt: "2026-12-27T07:00:00.000Z",
    metadata: null,
    labels: {
      "side-work.role": "side-chat",
      "side-work.mode": "ask",
      "side-work.parent": "agent_parent",
    },
  });
  assert.ok(fromLabels);
  assert.equal(fromLabels.parentAgentId, "agent_parent");
  assert.equal(fromLabels.workspaceId, "ws_1");
  assert.equal(fromLabels.mode, "ask");

  const nonSide = parseSideChatFromAgent({
    workspaceId: "ws_1",
    labels: { "side-work.role": "other" },
  });
  assert.equal(nonSide, null);
});

test("buildSideSystemPrompt and buildSideInitialPrompt render multiple collected excerpts cleanly", () => {
  const excerpts = [
    { text: "ETIMEDOUT on port 6379", sourceLabel: "Terminal" },
    { text: "socketTimeout: 50", sourceLabel: "src/redis.ts" },
  ];
  const sys = buildSideSystemPrompt({
    mode: "work",
    selectedExcerpts: excerpts,
    transcript: "",
  });
  assert.match(sys, /Selected excerpts \(2\)/);
  assert.match(sys, /\[Excerpt 1 \(Terminal\)\]/);
  assert.match(sys, /\[Excerpt 2 \(src\/redis\.ts\)\]/);

  const init = buildSideInitialPrompt({
    mode: "ask",
    selectedExcerpts: excerpts,
    question: "How are these related?",
  });
  assert.ok(init);
  assert.match(init, /2 collected excerpts/);
  assert.match(init, /Excerpt 1 \(Terminal\)/);
  assert.match(init, /How are these related\?/);
});

test("Merge Back does not report Paseo's forwarded user prompt as a tool action", () => {
  const result = buildMergeBackMarkdown({
    mode: "ask",
    sideTitle: "Quick question",
    items: [
      { type: "tool_call", name: "agent_message", callId: "forward", status: "completed",
        error: null, detail: { type: "plain_text", text: "Regarding this excerpt: test" } },
      { type: "assistant_message", text: "Answer" },
    ],
  });
  assert.equal(result.toolCalls, 0);
  assert.doesNotMatch(result.summaryMarkdown, /agent_message|Tool actions|Regarding this excerpt/);
  assert.match(result.summaryMarkdown, /Answer/);
});

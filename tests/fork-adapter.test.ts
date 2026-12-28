import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import {
  attemptNativeSessionFork,
  classifyForkProvider,
  encodeClaudeProjectPath,
  rewriteClaudeSessionJsonl,
  rewriteCodexSessionJsonl,
} from "../server/fork-adapter.ts";

test("classifyForkProvider and encodeClaudeProjectPath normalize provider and workspace paths", () => {
  assert.equal(classifyForkProvider("claude"), "claude");
  assert.equal(classifyForkProvider("claude-code"), "claude");
  assert.equal(classifyForkProvider("claude/claude-sonnet-4-6"), "claude");
  assert.equal(classifyForkProvider("codex"), "codex");
  assert.equal(classifyForkProvider("openai-codex"), "codex");
  assert.equal(classifyForkProvider("gemini"), null);
  assert.equal(classifyForkProvider("opencode"), null);

  assert.equal(
    encodeClaudeProjectPath("/Volumes/2TSSD/Projects/paseo-side-work"),
    "-Volumes-2TSSD-Projects-paseo-side-work",
  );
});

test("rewriteClaudeSessionJsonl updates sessionId while preserving message UUID chain", () => {
  const raw = [
    JSON.stringify({ type: "user", uuid: "u1", sessionId: "old-sess", message: { content: "hi" } }),
    JSON.stringify({
      type: "assistant",
      uuid: "a1",
      parentUuid: "u1",
      sessionId: "old-sess",
      message: { content: "hello" },
    }),
  ].join("\n");

  const rewritten = rewriteClaudeSessionJsonl(raw, "fork-sess-1");
  const lines = rewritten.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.equal(lines.length, 2);
  assert.equal(lines[0]!.sessionId, "fork-sess-1");
  assert.equal(lines[0]!.uuid, "u1");
  assert.equal(lines[1]!.sessionId, "fork-sess-1");
  assert.equal(lines[1]!.parentUuid, "u1");
});

test("rewriteCodexSessionJsonl updates session_meta id and preserves response items", () => {
  const raw = [
    JSON.stringify({
      type: "session_meta",
      payload: { id: "codex-old", cwd: "/repo", originator: "paseo" },
    }),
    JSON.stringify({
      type: "response_item",
      payload: { role: "assistant", content: [{ type: "output_text", text: "done" }] },
    }),
  ].join("\n");

  const now = new Date("2026-12-27T10:00:00.000Z");
  const rewritten = rewriteCodexSessionJsonl(raw, "codex-fork-1", now);
  const lines = rewritten.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.equal((lines[0]!.payload as Record<string, unknown>).id, "codex-fork-1");
  assert.equal((lines[0]!.payload as Record<string, unknown>).timestamp, now.toISOString());
  assert.equal((lines[0]!.payload as Record<string, unknown>).cwd, "/repo");
  assert.equal(lines[1]!.type, "response_item");
});

test("attemptNativeSessionFork falls back cleanly on Paseo 0.19.2 without import API and touches no files", async () => {
  const ctx = {
    paseo: {
      agents: {},
    },
  } as unknown as Pick<PluginHandlerContext, "paseo">;

  const res = await attemptNativeSessionFork(
    {
      strategy: "auto",
      workspaceId: "ws_1",
      parentAgent: {
        id: "agent_1",
        provider: "claude",
        cwd: "/repo",
        persistence: { sessionId: "sess-123" },
      },
      labels: { "side-work.role": "side-chat" },
      metadataPatch: {},
    },
    ctx,
  );

  assert.equal(res.forked, false);
  if (!res.forked) {
    assert.equal(res.reason, "host_import_unavailable");
  }
});

test("attemptNativeSessionFork clones Claude session JSONL and imports into host when supported", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "side-work-claude-"));
  try {
    const cwd = "/Volumes/Test/my-app";
    const projectDir = join(tempRoot, "projects", encodeClaudeProjectPath(cwd));
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(projectDir, "orig-claude-id.jsonl"),
      `${JSON.stringify({ type: "user", uuid: "u1", sessionId: "orig-claude-id", text: "hello" })}\n`,
      "utf8",
    );

    let importedArgs: Record<string, unknown> | null = null;
    let sentPrompt = "";
    let metadataWritten = false;

    const ctx = {
      paseo: {
        agents: {
          importSession: async (input: Record<string, unknown>) => {
            importedArgs = input;
            return {
              id: "agent_forked_claude",
              setMetadata: async () => {
                metadataWritten = true;
              },
              send: async (text: string) => {
                sentPrompt = text;
              },
            };
          },
        },
      },
    } as unknown as Pick<PluginHandlerContext, "paseo">;

    const res = await attemptNativeSessionFork(
      {
        strategy: "auto",
        workspaceId: "ws_1",
        parentAgent: {
          id: "agent_parent",
          provider: "claude",
          cwd,
          persistence: { sessionId: "orig-claude-id" },
        },
        labels: { "side-work.role": "side-chat" },
        metadataPatch: { "side-work": { version: 1 } },
        systemNote: "[Side Work]",
        initialPrompt: "Explain line 42",
      },
      ctx,
      {
        claudeHome: tempRoot,
        generateId: () => "forked-claude-uuid",
      },
    );

    assert.equal(res.forked, true);
    if (res.forked) {
      assert.equal(res.strategyUsed, "native-claude");
      assert.equal(res.agentId, "agent_forked_claude");
      assert.equal(res.forkSessionId, "forked-claude-uuid");
      const cloned = await readFile(res.forkedFilePath, "utf8");
      assert.match(cloned, /"sessionId":"forked-claude-uuid"/);
    }
    assert.equal((importedArgs as { sessionId?: string } | null)?.sessionId, "forked-claude-uuid");
    assert.equal(metadataWritten, true);
    assert.match(sentPrompt, /Explain line 42/);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("attemptNativeSessionFork clones Codex rollout JSONL and cleans up cloned file if import throws", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "side-work-codex-"));
  try {
    const sourceDir = join(tempRoot, "sessions", "2026", "12", "27");
    await mkdir(sourceDir, { recursive: true });
    await writeFile(
      join(sourceDir, "rollout-2026-12-27T08-00-00-orig-codex-id.jsonl"),
      `${JSON.stringify({ type: "session_meta", payload: { id: "orig-codex-id", cwd: "/repo" } })}\n`,
      "utf8",
    );

    const fixedNow = new Date("2026-12-27T11:22:33.000Z");
    const expectedForkFile = join(
      tempRoot,
      "sessions",
      "2026",
      "12",
      "27",
      "rollout-2026-12-27T11-22-33-forked-codex-uuid.jsonl",
    );

    const failingCtx = {
      paseo: {
        agents: {
          import: async () => {
            throw new Error("daemon rejected import");
          },
        },
      },
    } as unknown as Pick<PluginHandlerContext, "paseo">;

    const failed = await attemptNativeSessionFork(
      {
        strategy: "auto",
        workspaceId: "ws_1",
        parentAgent: {
          id: "agent_parent",
          provider: "codex",
          cwd: "/repo",
          persistence: { sessionId: "orig-codex-id" },
        },
        labels: {},
        metadataPatch: {},
      },
      failingCtx,
      {
        codexHome: tempRoot,
        now: () => fixedNow,
        generateId: () => "forked-codex-uuid",
      },
    );

    assert.equal(failed.forked, false);
    if (!failed.forked) {
      assert.match(failed.reason, /import_failed: daemon rejected import/);
    }
    // Verify orphan cloned file was cleaned up!
    await assert.rejects(() => stat(expectedForkFile));
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

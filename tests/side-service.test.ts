import assert from "node:assert/strict";
import test from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  formatProviderModelSpec,
  mergeBackSideChat,
  promoteSideChat,
  resolveProviderModelSpec,
  startSideChat,
} from "../server/side-service.ts";
import contributeServer from "../index.server.ts";
import { DEFAULT_SIDE_WORK_SETTINGS } from "../shared/settings.ts";
import { parseSideChatFromAgent, startSideChatRpc } from "../shared/contracts.ts";

test("formatProviderModelSpec preserves nested model slashes and rejects empty models", () => {
  assert.equal(formatProviderModelSpec("claude", "claude-sonnet-4-6"), "claude/claude-sonnet-4-6");
  assert.equal(
    formatProviderModelSpec("opencode", "anthropic/claude-sonnet-4-5"),
    "opencode/anthropic/claude-sonnet-4-5",
  );
  assert.equal(
    formatProviderModelSpec("codex/gpt-5.4", null),
    "codex/gpt-5.4",
  );
  assert.equal(formatProviderModelSpec("claude", null), null);
  assert.equal(formatProviderModelSpec("claude", "   "), null);
});

test("resolveProviderModelSpec uses runtimeInfo and provider listModels fallback", async () => {
  const noopCtx = {
    paseo: {
      providers: {
        listModels: async () => ({
          models: [
            { id: "model-alpha", isSelectable: true },
            { id: "model-default", isDefault: true, isSelectable: true },
          ],
        }),
      },
    },
  } as unknown as Pick<PluginHandlerContext, "paseo">;

  const fromRuntime = await resolveProviderModelSpec(
    { provider: "codex", model: null, runtimeInfo: { model: "gpt-5.4" } },
    noopCtx,
  );
  assert.equal(fromRuntime, "codex/gpt-5.4");

  const fromProviderCatalog = await resolveProviderModelSpec(
    { provider: "opencode", model: null, cwd: "/repo" },
    noopCtx,
  );
  assert.equal(fromProviderCatalog, "opencode/model-default");

  const emptyCtx = {
    paseo: {
      providers: {
        listModels: async () => ({ models: [] }),
      },
    },
  } as unknown as Pick<PluginHandlerContext, "paseo">;

  await assert.rejects(
    () => resolveProviderModelSpec({ provider: "custom", model: null }, emptyCtx),
    /Could not resolve a model for provider "custom"/,
  );
});

for (const [provider, model, fallback] of [
  ["claude", "claude-sonnet-4-6", "host_import_unavailable"],
  ["codex", "gpt-5.4", "host_import_unavailable"],
  ["gemini", "gemini-pro", "unsupported_provider"],
  ["opencode", "anthropic/claude-sonnet-4-5", "unsupported_provider"],
]) {
  test(provider + " inherits model, thinking and tool context on the 0.19.2 timeline fallback", async () => {
    let createdPayload: Record<string, unknown> | null = null;

    const ctx = {
      paseo: {
        agents: {
          ref: () => ({
            refresh: async () => ({
              agent: {
                id: "agent_parent",
                workspaceId: "ws_main",
                provider,
                model,
                persistence: { provider, sessionId: "fixture-session" },
                title: "Refactor Auth",
                cwd: "/repo",
                thinkingOptionId: null,
                effectiveThinkingOptionId: "high",
                options: { fast_mode: true },
              },
            }),
            current: () => null,
            timeline: {
              refetch: async () => ({
                entries: [
                  { item: { type: "user_message", text: "Fix auth" } },
                  {
                    item: {
                      type: "tool_call",
                      callId: "c1",
                      name: "shell",
                      status: "completed",
                      error: null,
                      detail: { type: "shell", command: "npm test", exitCode: 0 },
                    },
                  },
                ],
              }),
            },
          }),
        },
        workspaces: {
          ref: () => ({
            agents: {
              create: async (payload: Record<string, unknown>) => {
                createdPayload = payload;
                return { id: "agent_side_1" };
              },
            },
          }),
        },
      },
    } as unknown as PluginHandlerContext;

    const res = await startSideChat(
      {
        workspaceId: "ws_main",
        parentAgentId: "agent_parent",
        mode: "work",
        selectedText: "export function verifyToken()",
        question: "Add expiry test",
      },
      ctx,
      DEFAULT_SIDE_WORK_SETTINGS,
    );

    assert.equal(res.agentId, "agent_side_1");
    assert.equal(res.workspaceId, "ws_main");
    assert.equal(res.contextStats.includedToolCalls, 1);
    assert.ok(createdPayload);
    const config = (createdPayload as { config: Record<string, unknown> }).config;
    assert.equal(config.provider, provider + "/" + model);
    assert.equal(res.forkStrategyUsed, "timeline");
    assert.equal(res.forkFallbackReason, fallback);
    const created = createdPayload as { parent: string; metadata: Record<string, Record<string, string>> };
    assert.equal(created.parent, "agent_parent");
    assert.equal(created.metadata["side-work"].parentAgentId, created.parent);
    assert.equal(created.metadata["side-work"].mode, "work");
    assert.equal(config.thinkingOptionId, "high");
    assert.match(String(config.systemPrompt), /cmd=npm test exit=0/);
  });
}

test("mergeBackSideChat resolves parent via labels fallback when metadata is absent", async () => {
  const ctx = {
    paseo: {
      agents: {
        ref: () => ({
          refresh: async () => ({
            agent: {
              id: "agent_side_2",
              workspaceId: "ws_main",
              title: "[Ask] Why timeout?",
              metadata: null,
              labels: {
                "side-work.role": "side-chat",
                "side-work.mode": "ask",
                "side-work.parent": "agent_parent_9",
              },
            },
          }),
          current: () => null,
          timeline: {
            refetch: async () => ({
              entries: [
                { item: { type: "assistant_message", text: "Timeout was caused by 50ms socket limit." } },
              ],
            }),
          },
        }),
      },
    },
  } as unknown as PluginHandlerContext;

  const merged = await mergeBackSideChat({ sideAgentId: "agent_side_2" }, ctx);
  assert.equal(merged.parentAgentId, "agent_parent_9");
  assert.match(merged.summaryMarkdown, /Read-only Ask/);
  assert.match(merged.summaryMarkdown, /50ms socket limit/);
});

test("promoteSideChat matches worktree agent by unique nonce label without creating duplicates", async () => {
  let capturedNonce = "";
  let fallbackCreateCalled = false;

  const ctx = {
    paseo: {
      agents: {
        ref: () => ({
          refresh: async () => ({
            agent: {
              id: "agent_side_3",
              workspaceId: "ws_main",
              provider: "claude",
              model: "claude-sonnet-4-6",
              cwd: "/repo",
              title: "[Side] Build OAuth",
              metadata: null,
              labels: {
                "side-work.role": "side-chat",
                "side-work.mode": "work",
                "side-work.parent": "agent_parent",
              },
            },
          }),
          current: () => null,
          timeline: {
            refetch: async () => ({ entries: [] }),
          },
        }),
        list: async (opts: { filter?: { labels?: Record<string, string> } }) => {
          assert.equal(opts.filter?.labels?.["side-work.promote-nonce"], capturedNonce);
          return {
            entries: [
              {
                agent: {
                  id: "agent_worktree_primary",
                  workspaceId: "ws_worktree_new",
                },
              },
            ],
          };
        },
      },
      workspaces: {
        ref: () => ({
          refresh: async () => ({ id: "ws_main", projectId: "proj_1" }),
          current: () => ({ id: "ws_main", projectId: "proj_1" }),
        }),
        create: async (opts: { agent?: { labels?: Record<string, string> } }) => {
          capturedNonce = opts.agent?.labels?.["side-work.promote-nonce"] ?? "";
          assert.ok(capturedNonce.length > 0);
          return {
            id: "ws_worktree_new",
            agents: {
              create: async () => {
                fallbackCreateCalled = true;
                return { id: "agent_duplicate" };
              },
            },
          };
        },
      },
    },
  } as unknown as PluginHandlerContext;

  const promoted = await promoteSideChat(
    { sideAgentId: "agent_side_3", workspaceId: "ws_main", isolateWorktree: true },
    ctx,
    DEFAULT_SIDE_WORK_SETTINGS,
  );

  assert.equal(promoted.isolated, true);
  assert.equal(promoted.workspaceId, "ws_worktree_new");
  assert.equal(promoted.agentId, "agent_worktree_primary");
  assert.equal(fallbackCreateCalled, false);
});

test("index.server agent.open.before guards read-only ask mode only on interactive opens", async () => {
  type HookFn = (input: { request: Record<string, unknown> }) => Promise<Record<string, unknown> | void>;
  let hookHandler: HookFn | null = null;

  const mockServer = {
    registerSettings: () => ({
      read: async () => ({ status: "ready", revision: "1", values: DEFAULT_SIDE_WORK_SETTINGS }),
      subscribe: () => () => {},
    }),
    handle: () => {},
    addHook: (name: string, fn: HookFn) => {
      if (name === "agent.open.before") hookHandler = fn;
      return () => {};
    },
  } as unknown as PluginServerContext;

  const dispose = contributeServer(mockServer);
  assert.ok(hookHandler);

  const historyResult = await (hookHandler as HookFn)({
    request: {
      purpose: "history",
      workspaceId: "ws_1",
      metadata: {},
      labels: {
        "side-work.role": "side-chat",
        "side-work.mode": "ask",
        "side-work.parent": "p1",
      },
    },
  });
  assert.equal(historyResult, undefined);

  const askInteractiveResult = await (hookHandler as HookFn)({
    request: {
      purpose: "interactive",
      workspaceId: "ws_1",
      metadata: {},
      labels: {
        "side-work.role": "side-chat",
        "side-work.mode": "ask",
        "side-work.parent": "p1",
      },
      appendSystemPrompt: ["base"],
    },
  });
  assert.ok(askInteractiveResult);
  const prompts = askInteractiveResult.appendSystemPrompt as string[];
  assert.equal(prompts.length, 2);
  assert.match(prompts[1]!, /read-only Side Ask/);

  const workInteractiveResult = await (hookHandler as HookFn)({
    request: {
      purpose: "interactive",
      workspaceId: "ws_1",
      metadata: {},
      labels: {
        "side-work.role": "side-chat",
        "side-work.mode": "work",
        "side-work.parent": "p1",
      },
    },
  });
  assert.equal(workInteractiveResult, undefined);

  dispose();
});

test("buildPromoteBranchName produces valid git branch slugs for English, custom, and CJK titles", async () => {
  const { buildPromoteBranchName } = await import("../server/side-service.ts");
  assert.equal(buildPromoteBranchName("[Side] Fix Redis timeout", "agent_12345678"), "side/fix-redis-timeout");
  assert.equal(buildPromoteBranchName("feat/custom-branch", "agent_12345678"), "feat/custom-branch");
  assert.equal(buildPromoteBranchName("[Ask] 排查连接池超时问题", "agent_abcdef99"), "side/work-abcdef99");
});

test("promoteSideChat passes semantic branchName and optionally archives source side chat", async () => {
  let capturedBranch = "";
  let archivedCalled = false;

  const ctx = {
    paseo: {
      agents: {
        ref: () => ({
          refresh: async () => ({
            agent: {
              id: "agent_side_88",
              workspaceId: "ws_main",
              provider: "claude",
              model: "claude-sonnet-4-6",
              cwd: "/repo",
              title: "[Side] Extract Auth Helper",
              metadata: null,
              labels: {
                "side-work.role": "side-chat",
                "side-work.mode": "work",
                "side-work.parent": "agent_parent",
              },
            },
          }),
          current: () => null,
          timeline: { refetch: async () => ({ entries: [] }) },
          archive: async () => {
            archivedCalled = true;
            return { archivedAt: "2026-12-27T12:00:00.000Z" };
          },
        }),
        list: async () => ({
          entries: [{ agent: { id: "agent_wt_88", workspaceId: "ws_wt_88" } }],
        }),
      },
      workspaces: {
        ref: () => ({
          refresh: async () => ({ id: "ws_main", projectId: "proj_1" }),
          current: () => ({ id: "ws_main", projectId: "proj_1" }),
        }),
        create: async (opts: { source?: { branchName?: string } }) => {
          capturedBranch = opts.source?.branchName ?? "";
          return { id: "ws_wt_88", agents: { create: async () => ({ id: "dup" }) } };
        },
      },
    },
  } as unknown as PluginHandlerContext;

  const res = await promoteSideChat(
    {
      sideAgentId: "agent_side_88",
      workspaceId: "ws_main",
      isolateWorktree: true,
      archiveSource: true,
    },
    ctx,
    DEFAULT_SIDE_WORK_SETTINGS,
  );

  assert.equal(capturedBranch, "side/extract-auth-helper");
  assert.equal(res.branchName, "side/extract-auth-helper");
  assert.equal(res.archivedSource, true);
  assert.equal(archivedCalled, true);
});

test("deferred Ask skips native import, preserves read-only context and starts no turn", async () => {
  let createdPayload: Record<string, unknown> | null = null;
  let modelLookupStarted = false;
  const ctx = {
    paseo: {
      providers: {
        listModels: async () => {
          modelLookupStarted = true;
          return { models: [{ id: "gpt-5.4", isDefault: true }] };
        },
      },
      agents: {
        get importSession() {
          assert.fail("a deferred draft must not try to import or send a mode note");
        },
        ref: () => ({
          refresh: async () => ({
            agent: {
              id: "agent_parent",
              workspaceId: "ws_main",
              provider: "codex",
              model: null,
              persistence: { sessionId: "fixture-session" },
              title: "Refactor HTTP",
              cwd: "/repo",
              thinkingOptionId: "low",
              options: null,
            },
          }),
          current: () => null,
          timeline: {
            refetch: async () => {
              await new Promise<void>((resolve) => setImmediate(resolve));
              assert.ok(modelLookupStarted, "model lookup should overlap the timeline request");
              return { entries: [{ item: { type: "user_message", text: "Check retry logic" } }] };
            },
          },
        }),
      },
      workspaces: {
        ref: () => ({
          agents: {
            create: async (payload: Record<string, unknown>) => {
              createdPayload = payload;
              return { id: "agent_side_deferred" };
            },
          },
        }),
      },
    },
  } as unknown as PluginHandlerContext;

  const res = await startSideChat(
    {
      workspaceId: "ws_main",
      parentAgentId: "agent_parent",
      mode: "ask",
      selectedText: "Use exponential backoff with jitter",
      question: "  ",
      deferPrompt: true,
    },
    ctx,
    { ...DEFAULT_SIDE_WORK_SETTINGS, forkStrategy: "native" },
  );

  assert.equal(res.agentId, "agent_side_deferred");
  assert.equal(res.forkStrategyUsed, "timeline");
  assert.equal(createdPayload?.["prompt"], undefined);
  const config = createdPayload?.["config"] as { systemPrompt?: string; provider?: string } | undefined;
  assert.equal(config?.provider, "codex/gpt-5.4");
  assert.match(config?.systemPrompt ?? "", /READ-ONLY/);
  assert.match(config?.systemPrompt ?? "", /Use exponential backoff with jitter/);
  assert.match(config?.systemPrompt ?? "", /Check retry logic/);
});

test("deferred Work keeps all excerpts in context and honors an explicit question", async () => {
  const created: Array<{ prompt?: string; config: { systemPrompt: string } }> = [];
  const ctx = {
    paseo: {
      agents: {
        ref: () => ({
          refresh: async () => ({
            agent: {
              id: "parent", provider: "codex", model: "gpt-5.4", cwd: "/repo",
              persistence: { sessionId: "fixture-session" },
            },
          }),
          timeline: { refetch: async () => ({ entries: [] }) },
        }),
      },
      workspaces: {
        ref: () => ({
          agents: {
            create: async (payload: (typeof created)[number]) => {
              created.push(payload);
              return { id: "side" };
            },
          },
        }),
      },
    },
  } as unknown as PluginHandlerContext;
  const input = {
    workspaceId: "ws_main",
    parentAgentId: "parent",
    mode: "work" as const,
    selectedExcerpts: [{ text: "retry rule" }, { text: "timeout rule" }],
    deferPrompt: true,
  };
  await startSideChat(input, ctx, DEFAULT_SIDE_WORK_SETTINGS);
  assert.equal(created[0].prompt, undefined);
  assert.match(created[0].config.systemPrompt, /Side Work agent[\s\S]*retry rule[\s\S]*timeout rule/);

  const result = await startSideChat(
    { ...input, question: "Add tests" },
    ctx,
    DEFAULT_SIDE_WORK_SETTINGS,
  );
  assert.equal(result.forkFallbackReason, "host_import_unavailable");
  assert.match(created[1].prompt ?? "", /retry rule[\s\S]*timeout rule[\s\S]*Add tests/);
});

test("structured quote keeps navigation metadata after reload but sends only the recent snapshot at launch", async () => {
  const origin = {
    text: "Demo App 已加载新版",
    anchor: { messageId: "msg-test", before: "anchor-left", after: "anchor-right", occurrence: 0 },
  };
  const input = startSideChatRpc.input.parse({
    workspaceId: "ws_main", parentAgentId: "parent", mode: "ask", structuredQuote: true,
    selectedText: origin.text, selectedExcerpts: [origin], deferPrompt: false,
  });
  const created: Array<{
    config: { systemPrompt: string }; metadata: Record<string, unknown>; prompt?: string;
  }> = [];
  const ctx = {
    paseo: {
      agents: {
        ref: () => ({
          refresh: async () => ({
            agent: { id: "parent", title: "Side Work 插件开发", provider: "codex", model: "gpt-5.4" },
          }),
          timeline: { refetch: async () => ({
            entries: [
              { item: { type: "user_message", text: "Check setup" } },
              { item: { type: "tool_call", name: "shell", status: "completed", detail: { type: "shell", command: "npm test" } } },
            ],
          }) },
        }),
      },
      workspaces: { ref: () => ({ agents: {
        create: async (payload: (typeof created)[number]) => {
          created.push(payload);
          return { id: "side" };
        },
      } }) },
    },
  } as unknown as PluginHandlerContext;
  const launch = await startSideChat(input, ctx, DEFAULT_SIDE_WORK_SETTINGS);
  const result = startSideChatRpc.output.parse(JSON.parse(JSON.stringify(launch)));
  const reopened = parseSideChatFromAgent({ metadata: JSON.parse(JSON.stringify(created[0].metadata)) });
  assert.deepEqual(result.sideMeta, reopened);
  assert.equal(reopened?.parentTitle, "Side Work 插件开发");
  assert.deepEqual(reopened?.origins, [origin]);
  assert.equal(reopened?.structuredQuote, true);
  assert.equal(reopened?.forkStrategyUsed, "timeline");
  assert.deepEqual(reopened?.contextStats, result.contextStats);
  assert.equal(reopened?.contextStats?.includedMessages, 1);
  assert.equal(reopened?.contextStats?.includedToolCalls, 1);
  assert.equal(created[0].prompt, undefined);
  assert.match(created[0].config.systemPrompt, /READ-ONLY[\s\S]*<parent_context>[\s\S]*Check setup[\s\S]*cmd=npm test/);
  assert.doesNotMatch(created[0].config.systemPrompt, /Demo App|Selected excerpt|anchor-left|anchor-right|msg-test/);

  // Context metadata and anchor fragments are bounded independently of the full draft.
  const long = await startSideChat({
    ...input, selectedText: undefined,
    selectedExcerpts: [
      { text: "x".repeat(2248) + "🌲tail", anchor: { before: "a".repeat(202) + "left", after: "right" + "b".repeat(202) } },
      { text: "second", sourceLabel: "src/app.ts", anchor: { occurrence: 1 } },
    ],
  }, ctx, DEFAULT_SIDE_WORK_SETTINGS);
  const origins = long.sideMeta.origins!;
  assert.equal(origins[0].text, "x".repeat(2248) + "…");
  assert.equal(origins[0].anchor?.before, "a".repeat(124) + "left");
  assert.equal(origins[0].anchor?.after, "right" + "b".repeat(123));
  assert.deepEqual(origins[1], { text: "second", sourceLabel: "src/app.ts", anchor: { occurrence: 1 } });
});

test("old side agents and start responses still parse without origin or snapshot metadata", () => {
  const legacy = {
    version: 1, role: "side-chat", parentAgentId: "parent", workspaceId: "ws", mode: "ask",
    selectedExcerpt: "Original selection", createdAt: "2026-12-30T09:00:00Z",
  };
  assert.deepEqual(parseSideChatFromAgent({ metadata: { "side-work": legacy } }), legacy);
  const response = startSideChatRpc.output.parse({
    agentId: "side", workspaceId: "ws", title: "Earlier side", mode: "ask", placement: "beside",
    contextStats: { includedMessages: 0, includedToolCalls: 0, charCount: 0, truncated: false },
  });
  assert.equal(response.sideMeta, undefined);
});

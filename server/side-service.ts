import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import {
  SIDE_METADATA_KEY,
  excerptPreview,
  parseSideChatFromAgent,
  type ForkStrategyUsed,
  type SelectedExcerpt,
  type SideChatMetadata,
  type SideMode,
} from "../shared/contracts";
import type { SideWorkSettings } from "../shared/settings";
import {
  buildContextFromTimeline,
  buildMergeBackMarkdown,
  buildPromoteSeedPrompt,
  buildSideInitialPrompt,
  buildSideSystemPrompt,
  buildSideTitle,
  excerptCharBudget,
  normalizeSelectedExcerpts,
  truncateText,
} from "./context-builder";
import { attemptNativeSessionFork, classifyForkProvider, type ForkAdapterEnv } from "./fork-adapter";

/**
 * Formats Paseo's required `provider/model` string.
 * Paseo's SDK splits on the FIRST `/` (`indexOf("/")`), so nested model IDs
 * such as `anthropic/claude-sonnet-4` must stay intact after `${provider}/`.
 */
export function formatProviderModelSpec(
  provider: string,
  model: string | null | undefined,
): string | null {
  const cleanProvider = provider.trim();
  if (!cleanProvider) return null;
  if (cleanProvider.includes("/")) {
    const slash = cleanProvider.indexOf("/");
    if (slash > 0 && slash < cleanProvider.length - 1) return cleanProvider;
    return null;
  }
  const cleanModel = model?.trim();
  if (!cleanModel) return null;
  return `${cleanProvider}/${cleanModel}`;
}

export async function resolveProviderModelSpec(
  agent: {
    provider: string;
    model?: string | null;
    cwd?: string;
    runtimeInfo?: { model?: string | null } | null;
  },
  ctx: Pick<PluginHandlerContext, "paseo">,
): Promise<string> {
  const direct =
    formatProviderModelSpec(agent.provider, agent.model) ??
    formatProviderModelSpec(agent.provider, agent.runtimeInfo?.model);
  if (direct) return direct;

  try {
    const listed = await ctx.paseo.providers.listModels(agent.provider, {
      cwd: agent.cwd,
    });
    const models = listed.models ?? [];
    const preferred =
      models.find((m) => m.isDefault && m.isSelectable !== false) ??
      models.find((m) => m.isSelectable !== false) ??
      models[0];
    const resolved = formatProviderModelSpec(agent.provider, preferred?.id);
    if (resolved) return resolved;
  } catch {
    // Fall through to clear error below.
  }

  throw new Error(
    `Could not resolve a model for provider "${agent.provider}" to create a side chat.`,
  );
}

const MAX_SLUG_LENGTH = 50;

function validateBranchSlug(slug: string): { valid: boolean } {
  if (!slug || slug.length > 100) return { valid: false };
  if (!/^[a-z0-9-/]+$/.test(slug)) return { valid: false };
  if (slug.startsWith("-") || slug.endsWith("-") || slug.includes("--")) return { valid: false };
  return { valid: true };
}

function slugify(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length <= MAX_SLUG_LENGTH) return slug;
  const truncated = slug.slice(0, MAX_SLUG_LENGTH);
  const lastHyphen = truncated.lastIndexOf("-");
  if (lastHyphen > MAX_SLUG_LENGTH / 2) return truncated.slice(0, lastHyphen);
  return truncated.replace(/-+$/, "");
}

/**
 * Builds a valid git branch name for a promoted side worktree.
 * Preserves an explicitly provided valid branch name; otherwise generates a
 * clean `side/<slug>` branch name with a deterministic fallback for non-ASCII titles.
 */
export function buildPromoteBranchName(
  titleOrBranch: string | null | undefined,
  fallbackId: string,
): string {
  const raw = (titleOrBranch ?? "")
    .replace(/^\[(Side|Ask)\]\s*/i, "")
    .trim();

  if (raw && validateBranchSlug(raw).valid) {
    return raw;
  }

  const slug = slugify(raw);
  const shortId = slugify(fallbackId).slice(-8) || "task";
  const candidate = slug ? `side/${slug.slice(0, 42)}` : `side/work-${shortId}`;
  const cleaned = candidate.replace(/-+$/, "");
  if (validateBranchSlug(cleaned).valid) {
    return cleaned;
  }
  return `side/work-${shortId}`;
}

function boundedOrigins(excerpts: readonly SelectedExcerpt[]): SelectedExcerpt[] {
  const budget = excerptCharBudget(excerpts.length);
  return excerpts.map(({ text, sourceLabel, anchor }) => ({
    text: truncateText(text, budget),
    ...(sourceLabel && { sourceLabel: truncateText(sourceLabel, 512) }),
    // Store only the nearest context needed to disambiguate repeated text.
    ...(anchor && {
      anchor: {
        ...(anchor.messageId && { messageId: anchor.messageId.slice(0, 512) }),
        ...(anchor.before && { before: anchor.before.slice(-128).replace(/^[\uDC00-\uDFFF]/, "") }),
        ...(anchor.after && { after: anchor.after.slice(0, 128).replace(/[\uD800-\uDBFF]$/, "") }),
        ...(anchor.occurrence !== undefined && { occurrence: anchor.occurrence }),
      },
    }),
  }));
}

function toJsonMetadata(meta: SideChatMetadata): Record<string, JsonValue> {
  const record: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (value !== undefined) record[key] = value;
  }
  return record;
}

export async function startSideChat(
  input: {
    workspaceId: string;
    parentAgentId: string;
    mode: SideMode;
    selectedText?: string;
    sourceLabel?: string;
    selectedExcerpts?: SelectedExcerpt[];
    question?: string;
    deferPrompt?: boolean;
    structuredQuote?: boolean;
  },
  ctx: PluginHandlerContext,
  settings: SideWorkSettings,
  forkEnv?: ForkAdapterEnv,
) {
  const parentHandle = ctx.paseo.agents.ref(input.parentAgentId);
  const refreshed = await parentHandle.refresh();
  const parentAgent = refreshed?.agent ?? parentHandle.current();
  if (!parentAgent) {
    throw new Error(`Parent agent "${input.parentAgentId}" was not found.`);
  }

  const workspaceId = parentAgent.workspaceId ?? input.workspaceId;
  const excerpts = normalizeSelectedExcerpts(input);
  const primaryExcerpt = excerpts[0];

  const title = buildSideTitle({
    mode: input.mode,
    question: input.question,
    selectedText: input.selectedText,
    selectedExcerpts: excerpts,
    parentTitle: parentAgent.title,
  });

  const structuredQuote = input.structuredQuote === true && !input.question?.trim();
  const deferPrompt = structuredQuote || (input.deferPrompt && !input.question?.trim());
  const initialPrompt = deferPrompt
    ? undefined
    : buildSideInitialPrompt({
        mode: input.mode,
        selectedText: input.selectedText,
        sourceLabel: input.sourceLabel,
        selectedExcerpts: excerpts,
        question: input.question,
      });

  const baseLabels: Record<string, string> = {
    "side-work.role": "side-chat",
    "side-work.mode": input.mode,
    "side-work.parent": parentAgent.id,
  };

  const baseMeta: SideChatMetadata = {
    version: 1,
    role: "side-chat",
    parentAgentId: parentAgent.id,
    workspaceId,
    mode: input.mode,
    selectedExcerpt: excerptPreview(excerpts),
    parentTitle: parentAgent.title ? truncateText(parentAgent.title, 512) : undefined,
    origins: excerpts.length ? boundedOrigins(excerpts) : undefined,
    structuredQuote: structuredQuote || undefined,
    sourceLabel: excerpts.length > 1 || !primaryExcerpt?.sourceLabel
      ? undefined
      : truncateText(primaryExcerpt.sourceLabel, 512),
    createdAt: new Date().toISOString(),
  };

  // Native import sends the mode note as a turn even without a question.
  // A draft must stay silent, with its mode and context in the system prompt.
  const forkResult = await attemptNativeSessionFork(
    {
      strategy: deferPrompt ? "timeline" : settings.forkStrategy,
      workspaceId,
      parentAgent,
      labels: baseLabels,
      metadataPatch: {
        [SIDE_METADATA_KEY]: toJsonMetadata({
          ...baseMeta,
          forkStrategyUsed:
            classifyForkProvider(parentAgent.provider) === "codex"
              ? "native-codex"
              : "native-claude",
        }),
      },
      initialPrompt,
      systemNote:
        input.mode === "ask"
          ? "[Side Ask - Read-Only] Answer concisely based on the forked session history without modifying workspace files."
          : "[Side Work] This is a forked side branch of the main session. Stay scoped to the requested side task and do not revert unrelated main-branch edits.",
    },
    ctx,
    forkEnv,
  );

  if (forkResult.forked) {
    return {
      agentId: forkResult.agentId,
      workspaceId,
      title,
      mode: input.mode,
      placement: settings.defaultPlacement,
      contextStats: {
        includedMessages: 0,
        includedToolCalls: 0,
        charCount: 0,
        truncated: false,
      },
      forkStrategyUsed: forkResult.strategyUsed,
      sideMeta: { ...baseMeta, forkStrategyUsed: forkResult.strategyUsed },
    };
  }

  const [page, providerSpec] = await Promise.all([
    parentHandle.timeline.refetch({
      direction: "tail",
      limit: settings.maxTimelineEntries,
    }),
    resolveProviderModelSpec(parentAgent, ctx),
  ]);

  const timelineItems = page.entries.map((entry) => entry.item);
  const built = buildContextFromTimeline(timelineItems, {
    maxContextChars: settings.maxContextChars,
    includeToolCalls: settings.includeToolCalls,
  });

  const systemPrompt = buildSideSystemPrompt({
    mode: input.mode,
    parentTitle: parentAgent.title,
    // Removable quotes travel with the native message. A dismissed attachment
    // must not survive as a second, hidden selection in the system instructions.
    selectedExcerpts: structuredQuote ? undefined : excerpts,
    transcript: built.transcript,
  });

  const sideMeta: SideChatMetadata = {
    ...baseMeta,
    forkStrategyUsed: "timeline",
    contextStats: built.stats,
  };

  const thinkingOptionId =
    parentAgent.thinkingOptionId ?? parentAgent.effectiveThinkingOptionId ?? undefined;
  const created = await ctx.paseo.workspaces.ref(workspaceId).agents.create({
    parent: parentAgent.id,
    title,
    prompt: initialPrompt,
    config: {
      provider: providerSpec,
      thinkingOptionId,
      options: parentAgent.options ?? undefined,
      systemPrompt,
    },
    labels: {
      ...baseLabels,
      "side-work.fork": "timeline",
    },
    metadata: {
      [SIDE_METADATA_KEY]: toJsonMetadata(sideMeta),
    },
  });

  const strategyUsed: ForkStrategyUsed = "timeline";
  return {
    agentId: created.id,
    workspaceId,
    title,
    mode: input.mode,
    placement: settings.defaultPlacement,
    contextStats: built.stats,
    sideMeta,
    forkStrategyUsed: strategyUsed,
    forkFallbackReason: forkResult.reason,
  };
}

export async function mergeBackSideChat(
  input: {
    sideAgentId: string;
    parentAgentId?: string;
  },
  ctx: PluginHandlerContext,
) {
  const sideHandle = ctx.paseo.agents.ref(input.sideAgentId);
  const refreshed = await sideHandle.refresh();
  const sideAgent = refreshed?.agent ?? sideHandle.current();
  if (!sideAgent) {
    throw new Error(`Side agent "${input.sideAgentId}" was not found.`);
  }

  const meta = parseSideChatFromAgent(sideAgent);
  const resolvedParentId = input.parentAgentId ?? meta?.parentAgentId ?? null;
  if (!resolvedParentId) {
    throw new Error("Could not resolve the parent agent for this side chat.");
  }

  const page = await sideHandle.timeline.refetch({ direction: "tail", limit: 120 });
  const items = page.entries.map((entry) => entry.item);
  const sideTitle = sideAgent.title ?? "Side Chat";
  const built = buildMergeBackMarkdown({
    sideTitle,
    mode: meta?.mode ?? "work",
    selectedExcerpt: meta?.selectedExcerpt,
    items,
  });

  return {
    parentAgentId: resolvedParentId,
    sideTitle,
    summaryMarkdown: built.summaryMarkdown,
    assistantTurns: built.assistantTurns,
    toolCalls: built.toolCalls,
  };
}

export async function promoteSideChat(
  input: {
    sideAgentId: string;
    workspaceId: string;
    isolateWorktree: boolean;
    branchName?: string;
    archiveSource?: boolean;
  },
  ctx: PluginHandlerContext,
  settings: SideWorkSettings,
) {
  const sideHandle = ctx.paseo.agents.ref(input.sideAgentId);
  const refreshed = await sideHandle.refresh();
  const sideAgent = refreshed?.agent ?? sideHandle.current();
  if (!sideAgent) {
    throw new Error(`Side agent "${input.sideAgentId}" was not found.`);
  }

  const meta = parseSideChatFromAgent(sideAgent);
  const workspaceHandle = ctx.paseo.workspaces.ref(input.workspaceId);
  const workspace = (await workspaceHandle.refresh()) ?? workspaceHandle.current();

  const page = await sideHandle.timeline.refetch({
    direction: "tail",
    limit: settings.maxTimelineEntries,
  });
  const built = buildContextFromTimeline(
    page.entries.map((entry) => entry.item),
    {
      maxContextChars: settings.maxContextChars,
      includeToolCalls: settings.includeToolCalls,
    },
  );

  const cleanTitle = (sideAgent.title ?? "Promoted Side Task")
    .replace(/^\[(Side|Ask)\]\s*/i, "")
    .trim();
  const resolvedTitle = cleanTitle || "Promoted Side Task";
  const seedPrompt = buildPromoteSeedPrompt({
    sideTitle: resolvedTitle,
    selectedExcerpt: meta?.selectedExcerpt,
    transcript: built.transcript,
  });
  const providerSpec = await resolveProviderModelSpec(sideAgent, ctx);
  const thinkingOptionId =
    sideAgent.thinkingOptionId ?? sideAgent.effectiveThinkingOptionId ?? undefined;
  const shouldArchiveSource = input.archiveSource ?? settings.autoArchiveOnPromote;

  const maybeArchiveSource = async (): Promise<boolean> => {
    if (!shouldArchiveSource) return false;
    try {
      await sideHandle.archive();
      return true;
    } catch {
      return false;
    }
  };

  if (input.isolateWorktree && workspace?.projectId) {
    const promoteNonce = `${sideAgent.id}-${Date.now()}`;
    const resolvedBranchName = buildPromoteBranchName(
      input.branchName?.trim() || resolvedTitle,
      sideAgent.id,
    );
    const createdWorkspace = await ctx.paseo.workspaces.create({
      title: resolvedTitle,
      source: {
        kind: "worktree",
        cwd: sideAgent.cwd,
        projectId: workspace.projectId,
        action: "branch-off",
        branchName: resolvedBranchName,
      },
      agent: {
        title: resolvedTitle,
        cwd: sideAgent.cwd,
        config: {
          provider: providerSpec,
          thinkingOptionId,
          options: sideAgent.options ?? undefined,
          systemPrompt: seedPrompt,
        },
        labels: {
          "side-work.promoted-from": sideAgent.id,
          "side-work.promote-nonce": promoteNonce,
        },
        prompt:
          "Review the promoted side-chat context in your system instructions and confirm you are ready to continue working in this isolated worktree.",
      },
    });

    const agentsResult = await ctx.paseo.agents.list({
      filter: {
        labels: {
          "side-work.promote-nonce": promoteNonce,
        },
      },
      sort: [{ key: "created_at", direction: "desc" }],
      page: { limit: 20 },
    });
    const firstAgent = agentsResult.entries.find(
      (entry) => entry.agent.workspaceId === createdWorkspace.id,
    )?.agent;

    if (firstAgent) {
      const archivedSource = await maybeArchiveSource();
      return {
        workspaceId: createdWorkspace.id,
        agentId: firstAgent.id,
        isolated: true,
        title: resolvedTitle,
        branchName: resolvedBranchName,
        archivedSource,
      };
    }

    const fallbackAgent = await createdWorkspace.agents.create({
      title: resolvedTitle,
      config: {
        provider: providerSpec,
        thinkingOptionId,
        options: sideAgent.options ?? undefined,
        systemPrompt: seedPrompt,
      },
      labels: {
        "side-work.promoted-from": sideAgent.id,
      },
    });
    const archivedSource = await maybeArchiveSource();
    return {
      workspaceId: createdWorkspace.id,
      agentId: fallbackAgent.id,
      isolated: true,
      title: resolvedTitle,
      branchName: resolvedBranchName,
      archivedSource,
    };
  }

  const standalone = await workspaceHandle.agents.create({
    title: resolvedTitle,
    config: {
      provider: providerSpec,
      thinkingOptionId,
      options: sideAgent.options ?? undefined,
      systemPrompt: seedPrompt,
    },
    labels: {
      "side-work.promoted-from": sideAgent.id,
    },
    prompt:
      "Review the promoted side-chat context in your system instructions and summarize the next steps.",
  });
  const archivedSource = await maybeArchiveSource();

  return {
    workspaceId: input.workspaceId,
    agentId: standalone.id,
    isolated: false,
    title: resolvedTitle,
    archivedSource,
  };
}

export async function archiveSideChat(
  input: { sideAgentId: string },
  ctx: PluginHandlerContext,
) {
  const result = await ctx.paseo.agents.ref(input.sideAgentId).archive();
  return {
    archived: true,
    archivedAt: result.archivedAt ?? null,
  };
}

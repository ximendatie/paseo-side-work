import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const QUOTE_IDS_KEY = "side-work.quotedMessages";
export const SIDE_METADATA_KEY = "side-work";

export const SideModeSchema = z.enum(["ask", "work"]);
export type SideMode = z.infer<typeof SideModeSchema>;

export const SidePlacementSchema = z.enum(["beside", "explorer"]);
export type SidePlacement = z.infer<typeof SidePlacementSchema>;

export const ForkStrategySchema = z.enum(["auto", "native", "timeline"]);
export type ForkStrategy = z.infer<typeof ForkStrategySchema>;

export const ForkStrategyUsedSchema = z.enum(["native-claude", "native-codex", "timeline"]);
export type ForkStrategyUsed = z.infer<typeof ForkStrategyUsedSchema>;

export const ContextStatsSchema = z.object({
  includedMessages: z.number().int().nonnegative(),
  includedToolCalls: z.number().int().nonnegative(),
  charCount: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type ContextStats = z.infer<typeof ContextStatsSchema>;

export const ExcerptAnchorSchema = z.object({
  messageId: z.string().optional(),
  before: z.string().optional(),
  after: z.string().optional(),
  occurrence: z.number().int().nonnegative().optional(),
});
export type ExcerptAnchor = z.infer<typeof ExcerptAnchorSchema>;

export const SelectedExcerptSchema = z.object({
  text: z.string().min(1),
  sourceLabel: z.string().optional(),
  anchor: ExcerptAnchorSchema.optional(),
});
export type SelectedExcerpt = z.infer<typeof SelectedExcerptSchema>;

// Bound the persisted preview independently of the full editable draft.
export function excerptPreview(excerpts: readonly SelectedExcerpt[]): string | undefined {
  if (!excerpts.length) return undefined;
  const budget = Math.floor((1000 - (excerpts.length - 1) * 2) / excerpts.length);
  return excerpts.map(({ text, sourceLabel }, i) => {
    const label = excerpts.length === 1 ? "" : `${i + 1}. ${sourceLabel ? sourceLabel + " · " : ""}`;
    const line = label + text.trim();
    return line.length > budget ? line.slice(0, budget - 1).replace(/[\uD800-\uDBFF]$/, "") + "…" : line;
  }).join("\n\n");
}

export const SideChatMetadataSchema = z.object({
  version: z.literal(1),
  role: z.literal("side-chat"),
  parentAgentId: z.string().min(1),
  workspaceId: z.string().min(1),
  mode: SideModeSchema,
  parentTitle: z.string().optional(),
  contextStats: ContextStatsSchema.optional(),
  origins: z.array(SelectedExcerptSchema).optional(),
  structuredQuote: z.boolean().optional(),
  quotedMessageIds: z.array(z.string()).optional(),
  selectedExcerpt: z.string().optional(),
  sourceLabel: z.string().optional(),
  forkStrategyUsed: ForkStrategyUsedSchema.optional(),
  createdAt: z.string(),
});
export type SideChatMetadata = z.infer<typeof SideChatMetadataSchema>;

export function parseSideChatMetadata(
  metadata: Readonly<Record<string, unknown>> | null | undefined,
): SideChatMetadata | null {
  if (!metadata || typeof metadata !== "object") return null;
  const raw = metadata[SIDE_METADATA_KEY];
  const parsed = SideChatMetadataSchema.safeParse(raw);
  if (!parsed.success) return null;
  const ids = metadata[QUOTE_IDS_KEY];
  if (parsed.data.structuredQuote && Array.isArray(ids)) {
    parsed.data.quotedMessageIds = ids.filter((id): id is string => typeof id === "string" && !!id).slice(-20);
  }
  return parsed.data;
}

export function parseSideChatFromAgent(agent: {
  workspaceId?: string | null;
  createdAt?: string | null;
  metadata?: Readonly<Record<string, unknown>> | null;
  labels?: Readonly<Record<string, string>> | null;
}): SideChatMetadata | null {
  const fromMeta = parseSideChatMetadata(agent.metadata);
  if (fromMeta) return fromMeta;

  const labels = agent.labels;
  if (!labels || labels["side-work.role"] !== "side-chat") return null;
  const parentAgentId = labels["side-work.parent"];
  const workspaceId = agent.workspaceId ?? null;
  const modeResult = SideModeSchema.safeParse(labels["side-work.mode"]);
  if (!parentAgentId || !workspaceId || !modeResult.success) return null;

  const forkParsed = ForkStrategyUsedSchema.safeParse(labels["side-work.fork"]);

  return {
    version: 1,
    role: "side-chat",
    parentAgentId,
    workspaceId,
    mode: modeResult.data,
    forkStrategyUsed: forkParsed.success ? forkParsed.data : undefined,
    createdAt: agent.createdAt ?? new Date(0).toISOString(),
  };
}

export const startSideChatRpc = defineRpc({
  name: "side-work.start",
  input: z.object({
    workspaceId: z.string().min(1),
    parentAgentId: z.string().min(1),
    mode: SideModeSchema,
    selectedText: z.string().optional(),
    sourceLabel: z.string().optional(),
    selectedExcerpts: z.array(SelectedExcerptSchema).max(12).optional(),
    question: z.string().optional(),
    deferPrompt: z.boolean().optional(),
    structuredQuote: z.boolean().optional(),
  }),
  output: z.object({
    agentId: z.string().min(1),
    workspaceId: z.string().min(1),
    title: z.string(),
    mode: SideModeSchema,
    placement: SidePlacementSchema,
    contextStats: ContextStatsSchema,
    sideMeta: SideChatMetadataSchema.optional(),
    forkStrategyUsed: ForkStrategyUsedSchema.optional(),
    forkFallbackReason: z.string().optional(),
  }),
});

export const mergeBackSideChatRpc = defineRpc({
  name: "side-work.merge-back",
  input: z.object({
    sideAgentId: z.string().min(1),
    parentAgentId: z.string().min(1).optional(),
  }),
  output: z.object({
    parentAgentId: z.string().min(1),
    sideTitle: z.string(),
    summaryMarkdown: z.string(),
    assistantTurns: z.number().int().nonnegative(),
    toolCalls: z.number().int().nonnegative(),
  }),
});

export const promoteSideChatRpc = defineRpc({
  name: "side-work.promote",
  input: z.object({
    sideAgentId: z.string().min(1),
    workspaceId: z.string().min(1),
    isolateWorktree: z.boolean().default(true),
    branchName: z.string().optional(),
    archiveSource: z.boolean().optional(),
  }),
  output: z.object({
    workspaceId: z.string().min(1),
    agentId: z.string().min(1),
    isolated: z.boolean(),
    title: z.string(),
    branchName: z.string().optional(),
    archivedSource: z.boolean().optional(),
  }),
});

export const archiveSideChatRpc = defineRpc({
  name: "side-work.archive",
  input: z.object({
    sideAgentId: z.string().min(1),
  }),
  output: z.object({
    archived: z.boolean(),
    archivedAt: z.string().nullable(),
  }),
});

const noticeTarget = z.object({
  workspaceId: z.string().min(1),
  parentAgentId: z.string().min(1),
  sideAgentId: z.string().min(1),
});

export const sideNotices = defineSubscription({
  name: "side-work.notices",
  input: z.object({}),
  event: z.discriminatedUnion("kind", [
    noticeTarget.extend({ kind: z.literal("completed"), title: z.string() }),
    noticeTarget.extend({ kind: z.literal("conflict"), path: z.string(), count: z.number().int().positive() }),
  ]),
});
export type SideNotice = z.infer<typeof sideNotices.event>;

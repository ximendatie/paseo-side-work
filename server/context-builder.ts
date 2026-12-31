import type { AgentTimelineItem, ToolCallTimelineItem } from "@getpaseo/protocol/agent-types";
import type { ContextStats, SelectedExcerpt, SideMode } from "../shared/contracts";

export interface TimelineBuildOptions {
  maxContextChars: number;
  includeToolCalls: boolean;
  maxPerItemChars?: number;
}

export interface BuiltContext {
  transcript: string;
  stats: ContextStats;
}

const DEFAULT_MAX_PER_ITEM_CHARS = 2400;
const MAX_TOOL_SUMMARY_CHARS = 360;

export function truncateText(input: string, maxChars: number): string {
  const clean = input.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 1)).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

function summarizeUnknown(value: unknown, maxChars: number): string | null {
  if (value == null) return null;
  if (typeof value === "string") {
    const oneLine = value.replace(/\s+/g, " ").trim();
    return oneLine ? truncateText(oneLine, maxChars) : null;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const preferredKeys = [
      "command",
      "filePath",
      "file_path",
      "path",
      "pattern",
      "query",
      "url",
      "summary",
      "description",
      "title",
    ];
    const picked: string[] = [];
    for (const key of preferredKeys) {
      const candidate = record[key];
      if (typeof candidate === "string" && candidate.trim()) {
        picked.push(`${key}=${truncateText(candidate.replace(/\s+/g, " "), 120)}`);
      }
    }
    if (picked.length > 0) {
      return truncateText(picked.join(", "), maxChars);
    }
    try {
      const serialized = JSON.stringify(value);
      if (serialized && serialized !== "{}" && serialized !== "[]") {
        return truncateText(serialized, maxChars);
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function formatToolCallItem(item: ToolCallTimelineItem): string {
  const detail = item.detail;
  const parts: string[] = [`[Tool:${item.name} (${item.status})]`];

  if (detail && typeof detail === "object") {
    switch (detail.type) {
      case "shell": {
        parts.push(`cmd=${truncateText(detail.command.replace(/\s+/g, " "), 140)}`);
        if (detail.exitCode != null) parts.push(`exit=${detail.exitCode}`);
        if (detail.output && item.status === "completed") {
          const out = summarizeUnknown(detail.output, 140);
          if (out) parts.push(`out: ${out}`);
        }
        break;
      }
      case "read": {
        const range =
          detail.offset != null || detail.limit != null
            ? `:${detail.offset ?? 1}+${detail.limit ?? ""}`
            : "";
        parts.push(`file=${truncateText(detail.filePath, 140)}${range}`);
        break;
      }
      case "edit": {
        parts.push(`edit=${truncateText(detail.filePath, 140)}`);
        if (detail.unifiedDiff) {
          const diffPreview = summarizeUnknown(detail.unifiedDiff, 140);
          if (diffPreview) parts.push(`diff: ${diffPreview}`);
        }
        break;
      }
      case "write": {
        parts.push(`write=${truncateText(detail.filePath, 140)}`);
        break;
      }
      case "search": {
        parts.push(`query=${truncateText(detail.query.replace(/\s+/g, " "), 120)}`);
        if (detail.numMatches != null) parts.push(`matches=${detail.numMatches}`);
        else if (detail.numFiles != null) parts.push(`files=${detail.numFiles}`);
        else if (detail.filePaths && detail.filePaths.length > 0) {
          parts.push(`files=${truncateText(detail.filePaths.slice(0, 3).join(", "), 120)}`);
        }
        break;
      }
      case "fetch": {
        parts.push(`url=${truncateText(detail.url, 140)}`);
        if (detail.code != null) parts.push(`status=${detail.code}`);
        break;
      }
      case "worktree_setup": {
        parts.push(`branch=${truncateText(detail.branchName, 80)}`);
        break;
      }
      case "sub_agent": {
        if (detail.description) {
          parts.push(truncateText(detail.description.replace(/\s+/g, " "), 160));
        } else if (detail.subAgentType) {
          parts.push(detail.subAgentType);
        }
        break;
      }
      case "plan": {
        parts.push(truncateText(detail.text.replace(/\s+/g, " "), 180));
        break;
      }
      case "plain_text": {
        const text = detail.label ?? detail.text;
        if (text) parts.push(truncateText(text.replace(/\s+/g, " "), 180));
        break;
      }
      case "unknown": {
        const inputSummary = summarizeUnknown(detail.input, 160);
        if (inputSummary) parts.push(`in: ${inputSummary}`);
        if (item.status === "completed") {
          const outputSummary = summarizeUnknown(detail.output, 160);
          if (outputSummary) parts.push(`out: ${outputSummary}`);
        }
        break;
      }
      default: {
        const fallback = summarizeUnknown(detail, MAX_TOOL_SUMMARY_CHARS);
        if (fallback) parts.push(fallback);
        break;
      }
    }
  }

  if (item.status === "failed" && item.error != null) {
    const errSummary = summarizeUnknown(item.error, 160);
    if (errSummary) parts.push(`err: ${errSummary}`);
  }
  return truncateText(parts.join(" "), MAX_TOOL_SUMMARY_CHARS);
}

interface RenderedEntry {
  kind: "message" | "tool" | "meta";
  text: string;
}

export function buildContextFromTimeline(
  items: readonly AgentTimelineItem[],
  options: TimelineBuildOptions,
): BuiltContext {
  const maxPerItem = options.maxPerItemChars ?? DEFAULT_MAX_PER_ITEM_CHARS;
  const rendered: RenderedEntry[] = [];

  for (const item of items) {
    switch (item.type) {
      case "user_message": {
        const body = truncateText(item.text, maxPerItem);
        if (body) rendered.push({ kind: "message", text: `User: ${body}` });
        break;
      }
      case "assistant_message": {
        const body = truncateText(item.text, maxPerItem);
        if (body) rendered.push({ kind: "message", text: `Assistant: ${body}` });
        break;
      }
      case "tool_call": {
        if (options.includeToolCalls) {
          rendered.push({ kind: "tool", text: formatToolCallItem(item) });
        }
        break;
      }
      case "todo": {
        if (item.items.length > 0) {
          const summary = item.items
            .slice(0, 8)
            .map((t) => `${t.completed ? "[x]" : "[ ]"} ${truncateText(t.text, 80)}`)
            .join("; ");
          rendered.push({ kind: "meta", text: `[Todos] ${summary}` });
        }
        break;
      }
      case "error": {
        const msg = truncateText(item.message, 300);
        if (msg) rendered.push({ kind: "meta", text: `[Error] ${msg}` });
        break;
      }
      default:
        break;
    }
  }

  const kept: RenderedEntry[] = [];
  let charCount = 0;
  let truncated = false;

  for (let i = rendered.length - 1; i >= 0; i -= 1) {
    const entry = rendered[i]!;
    const separatorCost = kept.length > 0 ? 2 : 0;
    const nextSize = charCount + separatorCost + entry.text.length;
    if (nextSize > options.maxContextChars && kept.length > 0) {
      truncated = true;
      break;
    }
    kept.push(entry);
    charCount = nextSize;
  }

  kept.reverse();

  let includedMessages = 0;
  let includedToolCalls = 0;
  for (const entry of kept) {
    if (entry.kind === "message") includedMessages += 1;
    if (entry.kind === "tool") includedToolCalls += 1;
  }

  return {
    transcript: kept.map((entry) => entry.text).join("\n\n"),
    stats: {
      includedMessages,
      includedToolCalls,
      charCount,
      truncated,
    },
  };
}

export function normalizeSelectedExcerpts(input: {
  selectedText?: string;
  sourceLabel?: string;
  selectedExcerpts?: readonly SelectedExcerpt[];
}): SelectedExcerpt[] {
  const out: SelectedExcerpt[] = [];
  const seen = new Set<string>();

  const pushExcerpt = ({ text, sourceLabel, anchor }: SelectedExcerpt) => {
    const clean = text?.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push({ text: clean, sourceLabel: sourceLabel?.trim() || undefined, ...(anchor && { anchor }) });
  };

  input.selectedExcerpts?.forEach(pushExcerpt);
  if (input.selectedText) pushExcerpt({ text: input.selectedText, sourceLabel: input.sourceLabel });
  return out;
}

// Use the same text budget for persisted navigation targets and prompt excerpts.
export function excerptCharBudget(count: number): number {
  return count <= 1 ? 4000 : Math.max(600, Math.floor(4500 / count));
}

export function buildSideTitle(input: {
  mode: SideMode;
  question?: string;
  selectedText?: string;
  selectedExcerpts?: readonly SelectedExcerpt[];
  parentTitle?: string | null;
}): string {
  const prefix = input.mode === "ask" ? "[Ask]" : "[Side]";
  const firstExcerpt = input.selectedExcerpts?.[0]?.text;
  const candidate = (
    input.question ??
    firstExcerpt ??
    input.selectedText ??
    input.parentTitle ??
    "Side chat"
  )
    .replace(/\s+/g, " ")
    .trim();
  const short = truncateText(candidate || "Side chat", 46);
  return `${prefix} ${short}`;
}

export function buildSideSystemPrompt(input: {
  mode: SideMode;
  parentTitle?: string | null;
  selectedText?: string;
  sourceLabel?: string;
  selectedExcerpts?: readonly SelectedExcerpt[];
  transcript: string;
}): string {
  const sections: string[] = [];

  if (input.mode === "ask") {
    sections.push(
      [
        "You are a focused READ-ONLY Side Chat branched from the user's active main Paseo agent session.",
        "Your job is to inspect, explain, verify assumptions, and answer questions quickly without disrupting the main session.",
        "Rules:",
        "- Stay strictly read-only: do NOT edit files, run mutating shell commands, or alter git state unless the user explicitly asks you to switch to editing.",
        "- Keep answers concise, concrete, and directly anchored to the selected excerpt and parent context below.",
      ].join("\n"),
    );
  } else {
    sections.push(
      [
        "You are a focused Side Work agent branched from the user's active main Paseo agent session.",
        "The main agent may still be running in the same workspace directory.",
        "Rules:",
        "- Focus strictly on the side task or excerpt the user selected.",
        "- You may inspect files, run tools, and make targeted edits when asked, but NEVER revert or touch unrelated uncommitted changes made by the main agent.",
        "- When you finish a sub-task, summarize key conclusions, file paths, and next steps clearly so the user can Merge Back into the main chat.",
      ].join("\n"),
    );
  }

  if (input.parentTitle) {
    sections.push(`Parent session title: ${input.parentTitle}`);
  }

  const excerpts = normalizeSelectedExcerpts(input);
  const perBudget = excerptCharBudget(excerpts.length);
  if (excerpts.length === 1) {
    const only = excerpts[0]!;
    const label = only.sourceLabel ? ` (${only.sourceLabel})` : "";
    sections.push(
      `Selected excerpt that started this side chat${label}:\n"""\n${truncateText(only.text, perBudget)}\n"""`,
    );
  } else if (excerpts.length > 1) {
    const blocks = excerpts.map((item, idx) => {
      const label = item.sourceLabel ? ` (${item.sourceLabel})` : "";
      return `[Excerpt ${idx + 1}${label}]\n"""\n${truncateText(item.text, perBudget)}\n"""`;
    });
    sections.push(
      `Selected excerpts (${excerpts.length}) that started this side chat:\n\n${blocks.join("\n\n")}`,
    );
  }

  if (input.transcript.trim()) {
    sections.push(
      `Recent parent session transcript (including tool activity summaries):\n<parent_context>\n${input.transcript}\n</parent_context>`,
    );
  }

  return sections.join("\n\n");
}

function formatExcerptQuoteBlock(excerpt: SelectedExcerpt, index?: number): string {
  const caption = excerpt.sourceLabel ? ` (${excerpt.sourceLabel})` : "";
  const header = index != null ? `Excerpt ${index + 1}${caption}:` : "";
  const quoted = excerpt.text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return header ? `${header}\n${quoted}` : quoted;
}

export function buildSideInitialPrompt(input: {
  mode: SideMode;
  selectedText?: string;
  sourceLabel?: string;
  selectedExcerpts?: readonly SelectedExcerpt[];
  question?: string;
}): string | undefined {
  const question = input.question?.trim();
  const excerpts = normalizeSelectedExcerpts(input);

  if (!question && excerpts.length === 0) return undefined;

  if (excerpts.length === 0) {
    return question;
  }

  if (excerpts.length === 1) {
    const only = excerpts[0]!;
    const caption = only.sourceLabel ? ` (${only.sourceLabel})` : "";
    const quoted = formatExcerptQuoteBlock(only);
    if (question) {
      return `Regarding this excerpt${caption}:\n\n${quoted}\n\n${question}`;
    }
    if (input.mode === "ask") {
      return `Please explain and analyze this excerpt${caption} in the context of our main session:\n\n${quoted}`;
    }
    return `Let's continue working on this excerpt${caption} in this side chat. Summarize the current context briefly and confirm how we should proceed:\n\n${quoted}`;
  }

  const combined = excerpts.map((item, idx) => formatExcerptQuoteBlock(item, idx)).join("\n\n");
  if (question) {
    return `Regarding these ${excerpts.length} collected excerpts:\n\n${combined}\n\n${question}`;
  }
  if (input.mode === "ask") {
    return `Please explain and connect these ${excerpts.length} collected excerpts in the context of our main session:\n\n${combined}`;
  }
  return `Let's continue working on these ${excerpts.length} collected excerpts in this side chat. Summarize how they relate and confirm next steps:\n\n${combined}`;
}

export function buildMergeBackMarkdown(input: {
  sideTitle: string;
  mode: SideMode;
  selectedExcerpt?: string;
  items: readonly AgentTimelineItem[];
}): { summaryMarkdown: string; assistantTurns: number; toolCalls: number } {
  const assistantMessages: string[] = [];
  const toolSummaries: string[] = [];

  for (const item of input.items) {
    if (item.type === "assistant_message" && item.text.trim()) {
      assistantMessages.push(item.text.trim());
    } else if (item.type === "tool_call") {
      // Paseo forwards the initial side prompt as an agent_message tool card.
      // Repeating that prompt here would incorrectly report work by the assistant.
      if (item.name === "agent_message" && item.detail.type === "plain_text") continue;
      toolSummaries.push(formatToolCallItem(item));
    }
  }

  const lines: string[] = [
    `> **Merged from Side Chat** (${input.mode === "ask" ? "Read-only Ask" : "Side Work"}): ${input.sideTitle}`,
  ];

  if (input.selectedExcerpt && input.selectedExcerpt.trim()) {
    lines.push(`> Focus: ${truncateText(input.selectedExcerpt.replace(/\s+/g, " "), 180)}`);
  }

  lines.push("");

  if (assistantMessages.length > 0) {
    const latest = assistantMessages[assistantMessages.length - 1]!;
    lines.push(truncateText(latest, 3600));
  } else {
    lines.push("_(No assistant conclusion recorded in side chat yet.)_");
  }

  if (toolSummaries.length > 0) {
    lines.push("");
    lines.push("Tool actions performed in side chat:");
    for (const summary of toolSummaries.slice(-6)) {
      lines.push(`- ${summary}`);
    }
  }

  return {
    summaryMarkdown: lines.join("\n"),
    assistantTurns: assistantMessages.length,
    toolCalls: toolSummaries.length,
  };
}

export function buildPromoteSeedPrompt(input: {
  sideTitle: string;
  selectedExcerpt?: string;
  transcript: string;
}): string {
  const parts: string[] = [
    `This session was promoted from Side Chat "${input.sideTitle}" into an independent workspace.`,
    "Continue from the side chat context below without repeating completed work.",
  ];
  if (input.selectedExcerpt && input.selectedExcerpt.trim()) {
    parts.push(`Original selected excerpt:\n"""\n${truncateText(input.selectedExcerpt, 2500)}\n"""`);
  }
  if (input.transcript.trim()) {
    parts.push(`<side_chat_history>\n${input.transcript}\n</side_chat_history>`);
  }
  return parts.join("\n\n");
}

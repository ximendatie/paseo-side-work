import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { ForkStrategy, ForkStrategyUsed } from "../shared/contracts";

export type NativeForkProviderKind = "claude" | "codex";

export interface HostImportSessionInput {
  provider: string;
  sessionId: string;
  workspaceId: string;
  cwd: string;
  labels?: Record<string, string>;
}

export interface ImportedAgentLike {
  id: string;
  setMetadata?: (patch: Record<string, JsonValue>) => Promise<void>;
  send?: (text: string) => Promise<void>;
}

export type HostImportSessionFn = (
  input: HostImportSessionInput,
) => Promise<ImportedAgentLike>;

export interface ForkAdapterEnv {
  claudeHome?: string;
  codexHome?: string;
  now?: () => Date;
  generateId?: () => string;
}

export interface NativeForkRequest {
  strategy: ForkStrategy;
  workspaceId: string;
  parentAgent: {
    id: string;
    provider: string;
    cwd: string;
    persistence?: {
      sessionId?: string | null;
      nativeHandle?: string | null;
    } | null;
    runtimeInfo?: {
      sessionId?: string | null;
    } | null;
  };
  labels: Record<string, string>;
  metadataPatch: Record<string, JsonValue>;
  initialPrompt?: string;
  systemNote?: string;
}

export type NativeForkResult =
  | {
      forked: true;
      strategyUsed: Extract<ForkStrategyUsed, "native-claude" | "native-codex">;
      agentId: string;
      forkSessionId: string;
      forkedFilePath: string;
    }
  | {
      forked: false;
      reason: string;
    };

export function classifyForkProvider(provider: string): NativeForkProviderKind | null {
  const normalized = provider.trim().toLowerCase().split("/")[0] ?? "";
  if (normalized === "claude" || normalized === "claude-code" || normalized === "claude_code") {
    return "claude";
  }
  if (normalized === "codex" || normalized === "openai-codex" || normalized === "codex-cli") {
    return "codex";
  }
  return null;
}

export function resolveParentSessionId(
  parentAgent: NativeForkRequest["parentAgent"],
): string | null {
  const candidates = [
    parentAgent.persistence?.nativeHandle,
    parentAgent.persistence?.sessionId,
    parentAgent.runtimeInfo?.sessionId,
  ];
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

/**
 * Encodes a workspace path into Claude Code's `~/.claude/projects/<dir>` naming format.
 */
export function encodeClaudeProjectPath(cwd: string): string {
  return cwd.trim().replace(/[\\/:\s.]+/g, "-");
}

function getDefaultClaudeHome(): string {
  return process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude");
}

function getDefaultCodexHome(): string {
  return process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}

export async function findClaudeSessionFile(
  cwd: string,
  sessionId: string,
  claudeHome = getDefaultClaudeHome(),
): Promise<string | null> {
  const projectsRoot = join(claudeHome, "projects");
  const exactPath = join(projectsRoot, encodeClaudeProjectPath(cwd), `${sessionId}.jsonl`);
  if (await fileExists(exactPath)) {
    return exactPath;
  }

  try {
    const entries = await readdir(projectsRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidate = join(projectsRoot, entry.name, `${sessionId}.jsonl`);
      if (await fileExists(candidate)) {
        return candidate;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Rewrites top-level `sessionId` fields in a Claude Code JSONL transcript while keeping
 * message UUIDs, parent chains, and content intact for prompt-cache prefix reuse.
 */
export function rewriteClaudeSessionJsonl(
  rawJsonl: string,
  newSessionId: string,
): string {
  const lines = rawJsonl.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    throw new Error("Source Claude session JSONL is empty.");
  }

  const rewritten: string[] = [];
  let parsedRecords = 0;

  for (const line of lines) {
    const parsed = JSON.parse(line) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      parsedRecords += 1;
      if ("sessionId" in parsed || "type" in parsed) {
        parsed.sessionId = newSessionId;
      }
      rewritten.push(JSON.stringify(parsed));
    } else {
      rewritten.push(line);
    }
  }

  if (parsedRecords === 0) {
    throw new Error("Source Claude session JSONL contained no object records.");
  }

  return `${rewritten.join("\n")}\n`;
}

export async function cloneClaudeSessionFile(
  sourceFile: string,
  newSessionId: string,
): Promise<string> {
  const raw = await readFile(sourceFile, "utf8");
  const rewritten = rewriteClaudeSessionJsonl(raw, newSessionId);
  const targetFile = join(dirname(sourceFile), `${newSessionId}.jsonl`);
  await writeFile(targetFile, rewritten, { encoding: "utf8", flag: "wx" });
  return targetFile;
}

export async function findCodexSessionFile(
  sessionId: string,
  codexHome = getDefaultCodexHome(),
): Promise<string | null> {
  const sessionsRoot = join(codexHome, "sessions");
  const targetSuffix = `${sessionId}.jsonl`;

  const searchDir = async (dir: string, depth: number): Promise<string | null> => {
    if (depth > 4) return null;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return null;
    }

    // Sort descending so newest year/month/day folders are checked first.
    entries.sort((a, b) => b.name.localeCompare(a.name));

    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isFile() && entry.name.endsWith(targetSuffix)) {
        return fullPath;
      }
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const nested = await searchDir(join(dir, entry.name), depth + 1);
        if (nested) return nested;
      }
    }
    return null;
  };

  return searchDir(sessionsRoot, 0);
}

/**
 * Rewrites Codex `session_meta.payload.id` and timestamp while preserving all
 * conversation items (`response_item`, `turn_context`, etc.) for prompt-cache reuse.
 */
export function rewriteCodexSessionJsonl(
  rawJsonl: string,
  newSessionId: string,
  now: Date = new Date(),
): string {
  const lines = rawJsonl.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    throw new Error("Source Codex session JSONL is empty.");
  }

  let updatedMeta = false;
  const rewritten = lines.map((line) => {
    const parsed = JSON.parse(line) as Record<string, unknown>;
    if (
      parsed &&
      typeof parsed === "object" &&
      parsed.type === "session_meta" &&
      parsed.payload &&
      typeof parsed.payload === "object" &&
      !Array.isArray(parsed.payload)
    ) {
      updatedMeta = true;
      const payload = { ...(parsed.payload as Record<string, unknown>) };
      payload.id = newSessionId;
      payload.timestamp = now.toISOString();
      return JSON.stringify({ ...parsed, payload });
    }
    return line;
  });

  if (!updatedMeta) {
    throw new Error("Source Codex session JSONL is missing a session_meta header.");
  }

  return `${rewritten.join("\n")}\n`;
}

function formatCodexRolloutRelativePath(newSessionId: string, now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const yyyy = String(now.getUTCFullYear());
  const mm = pad(now.getUTCMonth() + 1);
  const dd = pad(now.getUTCDate());
  const hh = pad(now.getUTCHours());
  const min = pad(now.getUTCMinutes());
  const ss = pad(now.getUTCSeconds());
  return join(
    "sessions",
    yyyy,
    mm,
    dd,
    `rollout-${yyyy}-${mm}-${dd}T${hh}-${min}-${ss}-${newSessionId}.jsonl`,
  );
}

export async function cloneCodexSessionFile(
  sourceFile: string,
  newSessionId: string,
  codexHome = getDefaultCodexHome(),
  now: Date = new Date(),
): Promise<string> {
  const raw = await readFile(sourceFile, "utf8");
  const rewritten = rewriteCodexSessionJsonl(raw, newSessionId, now);
  const targetFile = join(codexHome, formatCodexRolloutRelativePath(newSessionId, now));
  await mkdir(dirname(targetFile), { recursive: true });
  await writeFile(targetFile, rewritten, { encoding: "utf8", flag: "wx" });
  return targetFile;
}

/**
 * Runtime feature detection for Paseo >= 0.22 native session import capability.
 * On Paseo 0.19.2, `paseo.agents` does not expose `import`/`importSession` yet,
 * so this safely returns `null` without mutating any local session files.
 */
export function detectHostImportFn(
  paseo: PluginHandlerContext["paseo"],
): HostImportSessionFn | null {
  const agentsApi = paseo.agents as unknown as Record<string, unknown> | undefined;
  if (!agentsApi) return null;

  const candidate =
    typeof agentsApi.importSession === "function"
      ? agentsApi.importSession
      : typeof agentsApi.import === "function"
        ? agentsApi.import
        : null;

  if (!candidate) return null;

  return async (input: HostImportSessionInput) => {
    const result = await (candidate as (arg: HostImportSessionInput) => Promise<ImportedAgentLike>).call(
      agentsApi,
      input,
    );
    if (!result || typeof result.id !== "string") {
      throw new Error("Host importAgentSession returned an invalid agent handle.");
    }
    return result;
  };
}

export async function attemptNativeSessionFork(
  request: NativeForkRequest,
  ctx: Pick<PluginHandlerContext, "paseo">,
  env: ForkAdapterEnv = {},
): Promise<NativeForkResult> {
  if (request.strategy === "timeline") {
    return { forked: false, reason: "strategy_timeline" };
  }

  const providerKind = classifyForkProvider(request.parentAgent.provider);
  if (!providerKind) {
    return { forked: false, reason: "unsupported_provider" };
  }

  const sourceSessionId = resolveParentSessionId(request.parentAgent);
  if (!sourceSessionId) {
    return { forked: false, reason: "missing_session_id" };
  }

  const importFn = detectHostImportFn(ctx.paseo);
  if (!importFn) {
    return { forked: false, reason: "host_import_unavailable" };
  }

  const now = (env.now ?? (() => new Date()))();
  const forkSessionId = (env.generateId ?? randomUUID)();
  let forkedFilePath: string | null = null;

  try {
    if (providerKind === "claude") {
      const sourceFile = await findClaudeSessionFile(
        request.parentAgent.cwd,
        sourceSessionId,
        env.claudeHome,
      );
      if (!sourceFile) {
        return { forked: false, reason: "session_file_not_found" };
      }
      forkedFilePath = await cloneClaudeSessionFile(sourceFile, forkSessionId);
    } else {
      const sourceFile = await findCodexSessionFile(sourceSessionId, env.codexHome);
      if (!sourceFile) {
        return { forked: false, reason: "session_file_not_found" };
      }
      forkedFilePath = await cloneCodexSessionFile(
        sourceFile,
        forkSessionId,
        env.codexHome,
        now,
      );
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return { forked: false, reason: `clone_failed: ${msg}` };
  }

  const strategyUsed: Extract<ForkStrategyUsed, "native-claude" | "native-codex"> =
    providerKind === "claude" ? "native-claude" : "native-codex";

  try {
    const imported = await importFn({
      provider: request.parentAgent.provider,
      sessionId: forkSessionId,
      workspaceId: request.workspaceId,
      cwd: request.parentAgent.cwd,
      labels: {
        ...request.labels,
        "side-work.fork": strategyUsed,
      },
    });

    if (typeof imported.setMetadata === "function") {
      await imported.setMetadata(request.metadataPatch).catch(() => {});
    }

    const promptToSend = [request.systemNote, request.initialPrompt]
      .filter((part): part is string => Boolean(part && part.trim()))
      .join("\n\n");

    if (promptToSend && typeof imported.send === "function") {
      await imported.send(promptToSend);
    }

    return {
      forked: true,
      strategyUsed,
      agentId: imported.id,
      forkSessionId,
      forkedFilePath,
    };
  } catch (error) {
    if (forkedFilePath) {
      await unlink(forkedFilePath).catch(() => {});
    }
    const msg = error instanceof Error ? error.message : String(error);
    return { forked: false, reason: `import_failed: ${msg}` };
  }
}

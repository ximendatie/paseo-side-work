import type { SelectionTray } from "./selection-tray";
import type {
  PluginClientContext,
  PluginComposer,
  PluginComposerSelector,
  PluginTabPlacement,
  PluginWorkspaceLayoutState,
} from "@getpaseo/plugin/client";
import {
  archiveSideChatRpc,
  mergeBackSideChatRpc,
  promoteSideChatRpc,
  startSideChatRpc,
  type SelectedExcerpt,
  type SideChatMetadata,
  type SideMode,
} from "../shared/contracts";

export interface LaunchSideChatInput {
  workspaceId: string;
  parentAgentId: string;
  mode: SideMode;
  selectedText?: string;
  sourceLabel?: string;
  selectedExcerpts?: SelectedExcerpt[];
  question?: string;
  deferPrompt?: boolean;
  prefillMarkdown?: string;
}

export interface LaunchSideChatOptions {
  onSideChatCreated?: (agentId: string, workspaceId: string, meta: SideChatMetadata) => void;
  composerTimeoutMs?: number;
}

export interface MergeBackOptions {
  copyText?: (text: string) => Promise<void>;
  composerTimeoutMs?: number;
}

export type ParentTabAction =
  | { kind: "focus"; tabId: string }
  | { kind: "open"; placement: PluginTabPlacement };

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function waitForComposer(
  client: Pick<PluginClientContext, "composers">,
  selector: PluginComposerSelector,
  options?: { timeoutMs?: number; intervalMs?: number },
): Promise<PluginComposer | null> {
  const immediate = client.composers(selector)[0];
  if (immediate) return immediate;

  const timeoutMs = options?.timeoutMs ?? 1500;
  const intervalMs = options?.intervalMs ?? 50;
  if (timeoutMs <= 0) return null;

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await delay(Math.min(intervalMs, Math.max(1, deadline - Date.now())));
    const found = client.composers(selector)[0];
    if (found) return found;
  }
  return client.composers(selector)[0] ?? null;
}

export function resolveParentTabAction(
  state: PluginWorkspaceLayoutState,
  parentAgentId: string,
  sideAgentId: string,
): ParentTabAction {
  const existingParent = state.tabs.find(
    (tab) => tab.panelId === "paseo/agent" && tab.params.agentId === parentAgentId,
  );
  if (existingParent) {
    return { kind: "focus", tabId: existingParent.id };
  }

  const sideTab = state.tabs.find(
    (tab) => tab.panelId === "paseo/agent" && tab.params.agentId === sideAgentId,
  );
  const otherMainPane = state.panes.find(
    (pane) => pane.kind === "main" && pane.id !== sideTab?.paneId,
  );
  if (otherMainPane) {
    return { kind: "open", placement: { type: "pane", paneId: otherMainPane.id } };
  }

  return { kind: "open", placement: { type: "focused" } };
}

function closeAgentTabIfOpen(
  client: PluginClientContext,
  workspaceId: string,
  agentId: string,
): void {
  try {
    const layout = client.workspaceLayout(workspaceId);
    const tab = layout
      .get()
      .tabs.find(
        (candidate) =>
          candidate.panelId === "paseo/agent" && candidate.params.agentId === agentId,
      );
    if (tab) {
      layout.close(tab.id);
    }
  } catch {
    // Ignore layout errors if workspace is no longer active on screen.
  }
}

export async function launchSideChat(
  client: PluginClientContext,
  input: LaunchSideChatInput,
  options?: LaunchSideChatOptions,
) {
  const { prefillMarkdown, ...rpcInput } = input;
  const result = await client.rpc(startSideChatRpc, rpcInput);
  const primaryExcerpt = input.selectedExcerpts?.[0]?.text ?? input.selectedText;
  const primarySource = input.selectedExcerpts?.[0]?.sourceLabel ?? input.sourceLabel;

  options?.onSideChatCreated?.(result.agentId, result.workspaceId, {
    version: 1,
    role: "side-chat",
    parentAgentId: input.parentAgentId,
    workspaceId: result.workspaceId,
    mode: result.mode,
    selectedExcerpt: primaryExcerpt?.trim() ? primaryExcerpt.trim().slice(0, 1000) : undefined,
    sourceLabel: primarySource,
    forkStrategyUsed: result.forkStrategyUsed,
    createdAt: new Date().toISOString(),
  });

  const layout = client.workspaceLayout(result.workspaceId);
  layout.open(
    { panelId: "paseo/agent", params: { agentId: result.agentId } },
    { placement: { type: result.placement } },
  );

  const shouldPrefill = Boolean(input.deferPrompt && !input.question?.trim());
  const quoteToPrefill = prefillMarkdown?.trim() || "";
  const hasInitialContent = Boolean(
    input.question?.trim() ||
      (!shouldPrefill &&
        (input.selectedText?.trim() ||
          (input.selectedExcerpts && input.selectedExcerpts.length > 0))),
  );

  if (shouldPrefill && quoteToPrefill) {
    const inserted = await insertQuoteIntoComposer(client, {
      agentId: result.agentId,
      markdown: quoteToPrefill,
      appendToDraft: true,
      allowFocusedFallback: false,
      timeoutMs: options?.composerTimeoutMs ?? 1500,
    });
    if (!inserted) {
      const composer = await waitForComposer(
        client,
        { agentId: result.agentId },
        { timeoutMs: 400 },
      );
      if (composer) await composer.focus().catch(() => {});
    }
  } else if (!hasInitialContent) {
    const composer = await waitForComposer(
      client,
      { agentId: result.agentId },
      { timeoutMs: options?.composerTimeoutMs ?? 1200 },
    );
    if (composer) {
      await composer.focus().catch(() => {});
    }
  }

  return result;
}

export async function insertQuoteIntoComposer(
  client: Pick<PluginClientContext, "composers">,
  input: {
    agentId?: string;
    markdown: string;
    allowFocusedFallback?: boolean;
    appendToDraft?: boolean;
    timeoutMs?: number;
  },
): Promise<boolean> {
  let composer: PluginComposer | null = null;
  if (input.agentId) {
    composer = await waitForComposer(
      client,
      { agentId: input.agentId },
      { timeoutMs: input.timeoutMs ?? 1200 },
    );
    if (!composer && input.allowFocusedFallback) {
      composer = client.composers({ focused: true })[0] ?? null;
    }
  } else {
    composer = client.composers({ focused: true })[0] ?? null;
  }

  if (!composer) return false;

  const prefix =
    composer.prompt.trim().length > 0 && !composer.prompt.endsWith("\n") ? "\n\n" : "";
  const insertion = `${prefix}${input.markdown}\n\n`;
  if (input.appendToDraft) {
    // The popover may leave a stale selection in the host composer. insertText
    // would replace that selection, including an accidentally selected draft.
    const draft = composer.prompt + insertion;
    composer.setPrompt(draft);
    await composer.focus({ selection: { start: draft.length, end: draft.length } }).catch(() => {});
  } else {
    composer.insertText(insertion);
    await composer.focus().catch(() => {});
  }
  return true;
}

export async function runMergeBack(
  client: PluginClientContext,
  input: { workspaceId: string; sideAgentId: string; parentAgentId?: string },
  options?: MergeBackOptions,
) {
  const result = await client.rpc(mergeBackSideChatRpc, {
    sideAgentId: input.sideAgentId,
    parentAgentId: input.parentAgentId,
  });

  try {
    const layout = client.workspaceLayout(input.workspaceId);
    const action = resolveParentTabAction(layout.get(), result.parentAgentId, input.sideAgentId);
    if (action.kind === "focus") {
      layout.focus(action.tabId);
    } else {
      layout.open(
        { panelId: "paseo/agent", params: { agentId: result.parentAgentId } },
        { placement: action.placement },
      );
    }
  } catch {
    // Parent may live in another workspace; composer.focus() can still reveal it.
  }

  const inserted = await insertQuoteIntoComposer(client, {
    agentId: result.parentAgentId,
    markdown: result.summaryMarkdown,
    allowFocusedFallback: false,
    timeoutMs: options?.composerTimeoutMs ?? 1500,
  });

  let copiedFallback = false;
  if (!inserted && options?.copyText) {
    try {
      await options.copyText(result.summaryMarkdown);
      copiedFallback = true;
    } catch {
      // Clipboard unavailable.
    }
  }

  return {
    ...result,
    inserted,
    copiedFallback,
  };
}

export async function runPromoteSideChat(
  client: PluginClientContext,
  input: {
    workspaceId: string;
    sideAgentId: string;
    isolateWorktree: boolean;
    branchName?: string;
    archiveSource?: boolean;
  },
) {
  const result = await client.rpc(promoteSideChatRpc, {
    sideAgentId: input.sideAgentId,
    workspaceId: input.workspaceId,
    isolateWorktree: input.isolateWorktree,
    branchName: input.branchName,
    archiveSource: input.archiveSource,
  });

  if (result.archivedSource) {
    closeAgentTabIfOpen(client, input.workspaceId, input.sideAgentId);
  }

  if (!result.isolated) {
    const layout = client.workspaceLayout(result.workspaceId);
    layout.open(
      { panelId: "paseo/agent", params: { agentId: result.agentId } },
      { placement: { type: "focused" } },
    );
  } else {
    try {
      const targetLayout = client.workspaceLayout(result.workspaceId);
      targetLayout.open(
        { panelId: "paseo/agent", params: { agentId: result.agentId } },
        { placement: { type: "focused" } },
      );
    } catch {
      // Newly created workspace may still be hydrating on client; composer.focus() can also reveal it.
      const composer = await waitForComposer(
        client,
        { agentId: result.agentId },
        { timeoutMs: 800 },
      );
      if (composer) {
        await composer.focus().catch(() => {});
      }
    }
  }

  return result;
}

export async function runArchiveSideChat(
  client: PluginClientContext,
  input: { workspaceId: string; sideAgentId: string },
) {
  closeAgentTabIfOpen(client, input.workspaceId, input.sideAgentId);
  return client.rpc(archiveSideChatRpc, { sideAgentId: input.sideAgentId });
}

/** The floating toolbar and the composer popover use the same consumption rules. */
export async function applyExcerptBatch(
  client: PluginClientContext,
  tray: SelectionTray,
  batch: ReturnType<SelectionTray["packageWith"]>,
  action:
    | { kind: "copy"; copyText: (text: string) => Promise<void> }
    | { kind: "quote"; agentId: string }
    | { kind: "launch"; mode: SideMode; agentId: string; workspaceId: string;
        question?: string; deferPrompt?: boolean;
        onSideChatCreated?: LaunchSideChatOptions["onSideChatCreated"] },
): Promise<boolean> {
  if (!batch.excerpts.length) return false;
  if (action.kind === "copy") {
    await action.copyText(batch.combinedMarkdown);
    return true;
  }
  if (action.kind === "quote") {
    const inserted = await insertQuoteIntoComposer(client, {
      agentId: action.agentId,
      markdown: batch.combinedMarkdown,
      appendToDraft: true,
      allowFocusedFallback: false,
      timeoutMs: 600,
    });
    if (!inserted) return false;
  } else {
    const single = batch.excerpts.length === 1 ? batch.excerpts[0] : undefined;
    const deferPrompt = action.deferPrompt ?? !action.question?.trim();
    await launchSideChat(client, {
      workspaceId: action.workspaceId,
      parentAgentId: action.agentId,
      mode: action.mode,
      selectedText: single?.text,
      sourceLabel: single?.sourceLabel,
      selectedExcerpts: single ? undefined : batch.excerpts,
      question: action.question,
      deferPrompt,
      prefillMarkdown: deferPrompt ? batch.combinedMarkdown : undefined,
    }, { onSideChatCreated: action.onSideChatCreated });
  }
  tray.remove(...batch.ids);
  return true;
}

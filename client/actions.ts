import { quoteItem, QUOTE_SOURCE } from "../shared/branch-quote";
import type { OpeningDraft } from "./opening-draft";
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
  excerptPreview,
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
  structuredQuote?: boolean;
}

interface LaunchPreview {
  draft?: OpeningDraft;
  submit?(agentId: string, expected: string): boolean;
  onUnsent?(): void;
  isOpen(): boolean;
  close(): void;
}

export interface LaunchSideChatOptions {
  showPreview?: (input: LaunchSideChatInput) => LaunchPreview | undefined;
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

// A known agent can have a composer snapshot before its native input is mounted.
// Focus waits for the actual input. Re-resolve after each asynchronous boundary
// because the host returns immutable snapshots and restores drafts on mount.
async function prefillSideComposer(
  client: PluginClientContext, agentId: string, markdown: string,
  active: () => boolean, timeoutMs = 10000,
  attachment?: ReturnType<typeof quoteItem>,
): Promise<boolean> {
  const selector = { agentId };
  const deadline = Date.now() + timeoutMs;
  try {
    const first = await waitForComposer(client, selector, { timeoutMs });
    if (!first || !active()) return false;
    await first.focus();
    if (!active()) return false;
    const mounted = await waitForComposer(client, selector, { timeoutMs: deadline - Date.now() });
    if (!mounted || !active()) return false;
    if (attachment) {
      if (mounted.attachments.some(a => a.sourceId === QUOTE_SOURCE && a.item.id === attachment.id)) return true;
      mounted.addAttachment({ sourceId: QUOTE_SOURCE, item: attachment });
      do {
        await delay(32);
        const current = client.composers(selector)[0];
        if (current?.attachments.some(a => a.sourceId === QUOTE_SOURCE && a.item.id === attachment.id)) {
          return true;
        }
      } while (active() && Date.now() < deadline);
      return false;
    }
    const previous = mounted.prompt;
    // A fast typist may already have entered their question during mounting.
    const draft = markdown + "\n\n" + previous;
    if (previous.startsWith(markdown)) return true;
    mounted.setPrompt(draft);

    // Allow the controlled input to paint. Never replay an edit over new typing,
    // a sent message, or a draft the user deliberately cleared.
    do {
      await delay(32);
      const updated = client.composers(selector)[0];
      if (updated?.prompt.includes(markdown)) {
        if (updated.prompt === draft && active()) {
          await updated.focus({ selection: { start: draft.length, end: draft.length } });
        }
        return true;
      }
      if (!active() || (updated && updated.prompt !== previous)) return false;
    } while (Date.now() < deadline);
  } catch (error) {
    console.warn("[side-work] Could not confirm the side draft", error);
  }
  return false;
}

// Transfer the explicitly edited preview to one native composer. No first
// message goes through the creation RPC, even when the user presses Enter early.
async function transferOpeningDraft(
  client: PluginClientContext, agentId: string, preview: LaunchPreview, draft: OpeningDraft,
  attachment: ReturnType<typeof quoteItem> | undefined, active: () => boolean, timeoutMs = 10000,
) {
  const ready = () => preview.isOpen() && active();
  const selector = { agentId };
  const deadline = Date.now() + timeoutMs;
  const first = await waitForComposer(client, selector, { timeoutMs });
  if (!first || !ready()) return false;
  await first.focus();
  const mounted = await waitForComposer(client, selector, { timeoutMs: deadline - Date.now() });
  if (!mounted || !ready()) return false;

  const opening = draft.getSnapshot();
  const existing = mounted.prompt;
  // If the native input already received keys, keep them and require another
  // deliberate send. Never submit a restored draft or extra attachments.
  const text = opening.text + existing;
  const wantsQuote = opening.quoted;
  const matches = (composer: PluginComposer) => composer.attachments.some(a =>
    a.sourceId === QUOTE_SOURCE && a.item.id === attachment?.id);
  const clean = !existing && mounted.attachments.every(a =>
    a.sourceId === QUOTE_SOURCE && a.item.id === attachment?.id);
  if (opening.text) mounted.setPrompt(text);
  if (wantsQuote && !attachment) return false;
  if (wantsQuote && attachment && !matches(mounted)) {
    mounted.addAttachment({ sourceId: QUOTE_SOURCE, item: attachment });
  }
  if (!opening.text && !wantsQuote) return true;

  do {
    await delay(24);
    if (!ready()) return false;
    const current = client.composers(selector)[0];
    if (!current) continue;
    if (wantsQuote && !matches(current)) continue;
    if (opening.text && current.prompt === existing) continue;
    if (opening.text && current.prompt !== text) {
      // Never replay the write over input that changed during mounting.
      return current.prompt.startsWith(opening.text);
    }
    if (opening.text && !existing) await current.focus({ selection: opening.selection });
    if (opening.queued && ready() && draft.getSnapshot().queued) {
      const verified = client.composers(selector)[0];
      const exact = clean && verified?.prompt === opening.text &&
        verified.attachments.length === (wantsQuote ? 1 : 0) && (!wantsQuote || matches(verified));
      // A missing or changed native control leaves a normal editable draft.
      // There is no second attempt, even if the host is slow to acknowledge.
      if (!exact || !preview.submit?.(agentId, opening.text)) preview.onUnsent?.();
    }
    return true;
  } while (Date.now() < deadline);
  return false;
}

export async function launchSideChat(
  client: PluginClientContext,
  input: LaunchSideChatInput,
  options?: LaunchSideChatOptions,
) {
  const { prefillMarkdown, ...rpcInput } = input;
  const defer = Boolean(input.deferPrompt && !input.question?.trim());
  const excerpts = input.selectedExcerpts ?? (input.selectedText ? [{ text: input.selectedText, sourceLabel: input.sourceLabel }] : []);
  const quote = defer ? prefillMarkdown?.trim() || excerpts
    .map(e => e.text.trim().replace(/^/gm, "> ")).join("\n\n") : undefined;
  let preview: LaunchPreview | undefined;
  if (quote && options?.showPreview) {
    try { preview = options.showPreview(input); }
    catch (error) { console.warn("[side-work] Preview unavailable", error); }
  }

  let result;
  let tabId: string | undefined;
  let preservePreview = false;
  try {
    result = await client.rpc(startSideChatRpc, rpcInput);
    options?.onSideChatCreated?.(result.agentId, result.workspaceId, result.sideMeta ?? {
      version: 1,
      role: "side-chat",
      parentAgentId: input.parentAgentId,
      workspaceId: result.workspaceId,
      mode: result.mode,
      selectedExcerpt: excerptPreview(excerpts),
      sourceLabel: excerpts.length > 1 ? undefined : excerpts[0]?.sourceLabel ?? input.sourceLabel,
      forkStrategyUsed: result.forkStrategyUsed,
      createdAt: new Date().toISOString(),
    });

    if (preview?.draft) await preview.draft.settle(preview.isOpen);
    // Respect a preview the user closed while the provider was still starting.
    if (preview && !preview.isOpen()) return { ...result, prefilled: false, dismissed: true };
    const layout = client.workspaceLayout(result.workspaceId);
    tabId = layout.open(
      { panelId: "paseo/agent", params: { agentId: result.agentId } },
      { placement: { type: result.placement } },
    )?.tabId;
    if (preview?.draft && quote) {
      const target = result.agentId;
      const active = () => {
        const state = layout.get();
        return !!tabId && (state.focusedTabId === tabId ||
          state.panes.some(p => p.kind === "explorer" && p.activeTabId === tabId));
      };
      const attachment = result.sideMeta?.structuredQuote && excerpts.length
        ? quoteItem(client.paseo.agents.ref(input.parentAgentId).address.serverId, input.parentAgentId, target, excerpts)
        : undefined;
      const prefilled = await transferOpeningDraft(client, target, preview, preview.draft,
        attachment, active, options?.composerTimeoutMs);
      if (!prefilled && preview.isOpen() && preview.draft.getSnapshot().text) {
        preservePreview = true;
        preview.draft.fail();
      }
      return { ...result, prefilled };
    }
  } catch (error) {
    if (preview?.draft?.getSnapshot().text && preview.isOpen()) {
      preservePreview = true;
      preview.draft.fail();
    }
    throw error;
  } finally {
    try { if (!preservePreview) preview?.close(); }
    catch (error) { console.warn("[side-work] Could not close preview", error); }
  }

  let prefilled: boolean | undefined;
  if (quote) {
    const layout = client.workspaceLayout(result.workspaceId);
    const active = () => {
      if (!tabId) return true;
      const state = layout.get();
      return state.focusedTabId === tabId || state.panes.some(p => p.kind === "explorer" && p.activeTabId === tabId);
    };
    const attachment = result.sideMeta?.structuredQuote && excerpts.length
      ? quoteItem(client.paseo.agents.ref(input.parentAgentId).address.serverId, input.parentAgentId, result.agentId, excerpts)
      : undefined;
    prefilled = await prefillSideComposer(client, result.agentId, quote, active, options?.composerTimeoutMs, attachment);
  } else if (!input.question?.trim() && !excerpts.length) {
    const composer = await waitForComposer(
      client,
      { agentId: result.agentId },
      { timeoutMs: options?.composerTimeoutMs ?? 1200 },
    );
    if (composer) await composer.focus().catch(() => {});
  }

  return { ...result, prefilled };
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
        showPreview?: LaunchSideChatOptions["showPreview"];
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
    const result = await launchSideChat(client, {
      workspaceId: action.workspaceId,
      parentAgentId: action.agentId,
      mode: action.mode,
      selectedText: single?.text,
      sourceLabel: single?.sourceLabel,
      selectedExcerpts: batch.excerpts,
      structuredQuote: deferPrompt && !action.question?.trim(),
      question: action.question,
      deferPrompt,
      prefillMarkdown: deferPrompt ? batch.combinedMarkdown : undefined,
    }, { onSideChatCreated: action.onSideChatCreated, showPreview: action.showPreview });
    // A dismissed preview should not re-open the selection toolbar or consume
    // any collected passages. The background-created side is still reachable.
    if ("dismissed" in result && result.dismissed) return true;
    if (result.prefilled === false) return false;
  }
  tray.remove(...batch.ids);
  return true;
}

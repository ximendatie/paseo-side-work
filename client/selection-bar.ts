import { SelectionTray, type TrayStorage } from "./selection-tray";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { makeTextAnchor } from "./text-anchor";
import type { SideChatMetadata, SideMode, ExcerptAnchor } from "../shared/contracts";
import { applyExcerptBatch, type LaunchSideChatOptions } from "./actions";
import { sideWorkMessages } from "./i18n";

/*
 * Paseo Desktop & Web selection bar.
 *
 * Host DOM selectors are centralized below so future Paseo UI updates can be
 * adjusted in one place. Uses a Shadow DOM root on document.body for CSS
 * isolation and a light-DOM slotted textarea so Paseo's global keyboard
 * shortcuts (Esc / Space) recognize editable focus.
 */
export const HOST_SELECTORS = {
  chatScroll: '[data-testid="agent-chat-scroll"], [data-testid^="agent-chat-"]',
  historyRow: "[data-message-id]",
  messageId: "data-message-id",
  messageText: '[data-message-text="true"]',
  userMessage: '[data-testid="user-message"]',
  trailingRow: '[data-testid="user-message-trailing-row"]',
  scroll: '[data-testid="agent-chat-scroll"]',
  composer: '[data-testid="message-input-root"]',
  composerInput: '[data-composer-input]',
  sendButton: 'button[aria-label="发送消息"],button[aria-label="Send message"]',
  sendArrow: 'svg path[d="m5 12 7-7 7 7"]',
  sendStem: 'path[d="M12 19V5"]',
  sendControl: 'button,[role="button"]',
  disabled: '[disabled],[aria-disabled="true"]',
  attachmentLine: '[data-testid="attachment-line"]',
  attachmentButtons: 'button[aria-label]',
  testId: "data-testid",
  activeAttributes: ["aria-selected", "data-active", "data-state", "data-message-id", "hidden"],
  quoteAttachment: '[data-testid="composer-plugin-resource-attachment-pill"]',
  outline: '[data-testid^="chat-outline-tick-"], [data-testid^="chat-outline-range-tick-"]',
  agentSurface: "[data-agent-id]",
  agentIdAttr: "data-agent-id",
  pane: '[data-testid^="workspace-pane-"]',
  focusedPane: '[data-testid^="workspace-pane-"][data-focused="true"]',
  activeAgentTab:
    '[data-testid^="workspace-tab-agent_"][aria-selected="true"], [data-testid^="workspace-tab-agent_"][data-active="true"], [data-testid^="workspace-tab-agent_"][data-state="active"]',
  anyAgentTab: '[data-testid^="workspace-tab-agent_"]',
  agentTabPrefix: "workspace-tab-agent_",
  selectedTab:
    '[data-testid^="workspace-tab-"][aria-selected="true"], [data-testid^="workspace-tab-"][data-active="true"], [data-testid^="workspace-tab-"][data-state="active"]',
  filePane: '[data-testid="workspace-file-pane"]',
  fileTabPrefix: "workspace-tab-file_",
  terminal: ".xterm",
  terminalTabPrefix: "workspace-tab-terminal_",
  codeBlock: '[data-paseo-markdown-tag="pre"]',
  codeLangAttr: "data-paseo-markdown-language",
  controls: 'button, [role="button"], [role="checkbox"], [role="menuitem"]',
  editable: 'input, textarea, [contenteditable="true"], [contenteditable=""]',
} as const;

export interface DomRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface DomEvent {
  readonly type: string;
  readonly target: DomNode | null;
  preventDefault(): void;
  stopPropagation(): void;
}

export interface DomMouseEvent extends DomEvent {
  readonly clientX?: number;
  readonly clientY?: number;
}

export interface DomKeyboardEvent extends DomEvent {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
}

export interface DomEventTarget {
  addEventListener(type: string, listener: (event: DomEvent) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: DomEvent) => void, capture?: boolean): void;
}

export interface DomNode extends DomEventTarget {
  readonly nodeType: number;
  readonly parentElement: DomElement | null;
  readonly isConnected: boolean;
}

export interface DomStyle {
  setProperty(name: string, value: string, priority?: string): void;
}

export interface DomElement extends DomNode {
  readonly style: DomStyle;
  textContent: string | null;
  innerHTML: string;
  hidden: boolean;
  closest(selector: string): DomElement | null;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): ArrayLike<DomElement>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  appendChild<T extends DomNode>(child: T): T;
  contains(node: DomNode | null): boolean;
  remove(): void;
  attachShadow(init: { mode: "open" }): DomShadowRoot;
  focus(options?: { preventScroll?: boolean }): void;
}

export interface DomTextArea extends DomElement {
  value: string;
  placeholder: string;
  rows: number;
  disabled: boolean;
}

export interface DomShadowRoot {
  innerHTML: string;
  querySelector(selector: string): DomElement | null;
}

export interface DomRange {
  readonly commonAncestorContainer: DomNode;
  readonly startContainer?: DomNode;
  readonly endContainer?: DomNode;
  readonly startOffset?: number;
  readonly endOffset?: number;
  cloneRange?(): {
    selectNodeContents(node: DomNode): void;
    setEnd(node: DomNode, offset: number): void;
    toString(): string;
  };
  getBoundingClientRect(): DomRect;
}

export interface DomSelection {
  readonly isCollapsed: boolean;
  readonly rangeCount: number;
  getRangeAt(index: number): DomRange;
  toString(): string;
  removeAllRanges(): void;
}

export interface DomDocument extends DomEventTarget {
  readonly body: DomElement | null;
  querySelector?(selector: string): DomElement | null;
  querySelectorAll(selector: string): ArrayLike<DomElement>;
  createElement(tag: "div"): DomElement;
  createElement(tag: "textarea"): DomTextArea;
}

declare const window:
  | (DomEventTarget & {
      readonly location?: { readonly pathname?: string; readonly hash?: string };
      readonly sessionStorage?: TrayStorage;
      readonly MutationObserver?: new (callback: (records: Array<{
        addedNodes: ArrayLike<DomNode>;
        removedNodes: ArrayLike<DomNode>;
      }>) => void) => {
        observe(node: DomElement, options: object): void;
        disconnect(): void;
      };
      readonly innerWidth: number;
      readonly innerHeight: number;
      getSelection(): DomSelection | null;
      setTimeout(callback: () => void, ms: number): number;
      clearTimeout(handle: number): void;
    })
  | undefined;

declare const document: DomDocument | undefined;

export { MAX_TRAY_ITEMS, SelectionTray } from "./selection-tray";

export function captureOrigin(range: DomRange): ExcerptAnchor | undefined {
  const start = range.startContainer;
  const end = range.endContainer;
  const root = asElement(start)?.closest(HOST_SELECTORS.messageText);
  const messageId = root?.closest(HOST_SELECTORS.historyRow)?.getAttribute(HOST_SELECTORS.messageId);
  if (!root || !messageId || !start || !end || !root.contains(end)) return;
  if (!range.cloneRange) return { messageId };
  const left = range.cloneRange();
  left.selectNodeContents(root);
  left.setEnd(start, range.startOffset ?? 0);
  const a = left.toString().length;
  left.setEnd(end, range.endOffset ?? 0);
  return makeTextAnchor(messageId, root.textContent ?? "", a, left.toString().length);
}

interface SelectionSnapshot {
  anchor?: ExcerptAnchor;
  text: string;
  markdownQuote: string;
  agentId: string;
  sourceLabel?: string;
  rect: DomRect;
  fallbackPoint: { x: number; y: number } | null;
}

export interface InstallSelectionBarOptions {
  isWeb?: boolean;
  mountTray?: (agentId: string, workspaceId: string, tray: SelectionTray) => () => void;
  copyText?: (text: string) => Promise<void>;
  showPreview?: LaunchSideChatOptions["showPreview"];
  onSideChatCreated?: (agentId: string, workspaceId: string, meta: SideChatMetadata) => void;
}

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  ts: "ts",
  tsx: "tsx",
  js: "js",
  jsx: "jsx",
  mjs: "js",
  cjs: "js",
  json: "json",
  md: "md",
  py: "python",
  rb: "ruby",
  go: "go",
  rs: "rust",
  sh: "sh",
  bash: "sh",
  zsh: "sh",
  yml: "yaml",
  yaml: "yaml",
  sql: "sql",
  css: "css",
  html: "html",
  swift: "swift",
  kt: "kotlin",
  java: "java",
  c: "c",
  cpp: "cpp",
  h: "c",
};

export function asElement(node: DomNode | null | undefined): DomElement | null {
  if (!node) return null;
  return node.nodeType === 1 ? (node as DomElement) : node.parentElement;
}

export function isEditableElement(anchor: DomElement): boolean {
  return Boolean(anchor.closest(HOST_SELECTORS.editable));
}

export function isSelectableSurface(anchor: DomElement): boolean {
  if (isEditableElement(anchor)) return false;
  return Boolean(
    anchor.closest(HOST_SELECTORS.chatScroll) ||
      anchor.closest(HOST_SELECTORS.filePane) ||
      anchor.closest(HOST_SELECTORS.terminal),
  );
}

/**
 * Resolves the most specific selectable element for a DOM range.
 * When a user drags across two sibling chat messages, `commonAncestorContainer`
 * may sit above `chatScroll`, while `startContainer` / `endContainer` remain inside it.
 */
export function resolveSelectionAnchor(range: DomRange): DomElement | null {
  const candidates = [
    asElement(range.startContainer),
    asElement(range.endContainer),
    asElement(range.commonAncestorContainer),
  ];
  for (const el of candidates) {
    if (el && isSelectableSurface(el)) {
      return el;
    }
  }
  return null;
}

export function inferCodeLanguage(sourceLabel?: string): string {
  if (!sourceLabel) return "";
  if (sourceLabel === "Terminal") return "sh";
  const match = /\.([a-z0-9]+)$/i.exec(sourceLabel.trim());
  if (!match) return "";
  return EXTENSION_LANGUAGE_MAP[match[1]!.toLowerCase()] ?? "";
}

export function formatSelectionAsMarkdown(
  text: string,
  anchor: DomElement,
  sourceLabel?: string,
): string {
  const clean = text.trim();
  const codeBlock = anchor.closest(HOST_SELECTORS.codeBlock);
  if (codeBlock) {
    const lang = codeBlock.getAttribute(HOST_SELECTORS.codeLangAttr) ?? "";
    const header = sourceLabel ? `${sourceLabel}\n` : "";
    return `${header}\`\`\`${lang}\n${clean}\n\`\`\``;
  }

  if (anchor.closest(HOST_SELECTORS.terminal) || anchor.closest(HOST_SELECTORS.filePane)) {
    const lang = inferCodeLanguage(sourceLabel);
    const header = sourceLabel ? `\`${sourceLabel}\`\n` : "";
    return `${header}\`\`\`${lang}\n${clean}\n\`\`\``;
  }

  const quoted = clean
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return sourceLabel ? `> **${sourceLabel}**\n${quoted}` : quoted;
}

function extractAgentIdFromTab(tab: DomElement | null): string | null {
  const testId = tab?.getAttribute("data-testid") ?? null;
  if (testId && testId.startsWith(HOST_SELECTORS.agentTabPrefix)) {
    const id = testId.slice(HOST_SELECTORS.agentTabPrefix.length);
    return id || null;
  }
  return null;
}

function extractSourceLabelFromTab(tab: DomElement | null, anchor: DomElement): string | undefined {
  const tabId = tab?.getAttribute("data-testid") ?? "";
  if (tabId.startsWith(HOST_SELECTORS.fileTabPrefix)) {
    const humanLabel =
      tab?.getAttribute("title")?.trim() ||
      tab?.getAttribute("aria-label")?.trim() ||
      tab?.textContent?.trim();
    return humanLabel || tabId.slice(HOST_SELECTORS.fileTabPrefix.length);
  }
  if (tabId.startsWith(HOST_SELECTORS.terminalTabPrefix) || anchor.closest(HOST_SELECTORS.terminal)) {
    return "Terminal";
  }
  return undefined;
}

export interface HostRouteContext {
  readonly serverId: string | null;
  readonly workspaceId: string | null;
}

function safeDecode(segment: string | undefined): string | null {
  if (!segment) return null;
  try {
    return decodeURIComponent(segment).trim() || null;
  } catch {
    return segment.trim() || null;
  }
}

export function parseHostRoute(
  location?: { readonly pathname?: string; readonly hash?: string } | null,
): HostRouteContext {
  const candidates = [location?.pathname ?? "", (location?.hash ?? "").replace(/^#/, "")];
  for (const raw of candidates) {
    if (!raw) continue;
    const match = /\/h\/([^/?#]+)(?:\/workspace\/([^/?#]+))?/.exec(raw);
    if (match) {
      return {
        serverId: safeDecode(match[1]),
        workspaceId: safeDecode(match[2]),
      };
    }
  }
  return { serverId: null, workspaceId: null };
}

export function isForeignHostRoute(
  route: HostRouteContext,
  ownServerId: string | null | undefined,
): boolean {
  return Boolean(route.serverId && ownServerId && route.serverId !== ownServerId);
}

export function resolveAgentIdForElement(
  anchor: DomElement,
  doc: Pick<DomDocument, "querySelector" | "querySelectorAll"> | undefined = typeof document !== "undefined"
    ? document
    : undefined,
  focusedAgentId?: string | null,
): { agentId: string | null; sourceLabel?: string } {
  const directSurface = anchor.closest(HOST_SELECTORS.agentSurface);
  const directAgentId = directSurface?.getAttribute(HOST_SELECTORS.agentIdAttr)?.trim() || null;
  if (directAgentId && anchor.closest(HOST_SELECTORS.chatScroll)) {
    return { agentId: directAgentId };
  }

  const pane = anchor.closest(HOST_SELECTORS.pane);
  const isChat = Boolean(anchor.closest(HOST_SELECTORS.chatScroll));
  if (pane) {
    const activeAgentId = extractAgentIdFromTab(pane.querySelector(HOST_SELECTORS.activeAgentTab));
    if (activeAgentId) {
      return { agentId: activeAgentId };
    }
    if (isChat) {
      const paneAgentTabs = pane.querySelectorAll(HOST_SELECTORS.anyAgentTab);
      if (paneAgentTabs.length === 1) {
        const onlyAgentId = extractAgentIdFromTab(paneAgentTabs[0] ?? null);
        if (onlyAgentId) return { agentId: onlyAgentId };
      }
    }
  }

  const selectedTab = pane?.querySelector(HOST_SELECTORS.selectedTab) ?? null;
  const sourceLabel = extractSourceLabelFromTab(selectedTab, anchor);

  if (doc) {
    const focusedPane = doc.querySelector?.(HOST_SELECTORS.focusedPane) ?? null;
    if (focusedPane) {
      const focusedPaneAgent = extractAgentIdFromTab(
        focusedPane.querySelector(HOST_SELECTORS.activeAgentTab),
      );
      if (focusedPaneAgent) {
        return { agentId: focusedPaneAgent, sourceLabel };
      }
    }

    const visibleActive = doc.querySelectorAll(HOST_SELECTORS.activeAgentTab);
    for (let i = 0; i < visibleActive.length; i += 1) {
      const id = extractAgentIdFromTab(visibleActive[i] ?? null);
      if (id) {
        return { agentId: id, sourceLabel };
      }
    }

    const allAgents = doc.querySelectorAll(HOST_SELECTORS.anyAgentTab);
    if (allAgents.length === 1) {
      const onlyId = extractAgentIdFromTab(allAgents[0] ?? null);
      if (onlyId) {
        return { agentId: onlyId, sourceLabel };
      }
    }
  }

  if (focusedAgentId) {
    return { agentId: focusedAgentId, sourceLabel };
  }

  return { agentId: null, sourceLabel };
}

export function computeBarPosition(
  rect: DomRect,
  viewport: { innerWidth: number; innerHeight: number },
  options?: { expanded?: boolean; hasTray?: boolean; fallbackPoint?: { x: number; y: number } | null },
): { left: number; top: number } {
  const barWidth = options?.expanded ? 400 : 390;
  const trayExtra = options?.hasTray ? 34 : 0;
  const barHeight = (options?.expanded ? 196 : 48) + trayExtra;
  const margin = 12;

  const hasRect = rect.width > 0 || rect.height > 0;
  const anchorLeft = hasRect ? rect.left : (options?.fallbackPoint?.x ?? margin);
  const anchorTop = hasRect ? rect.top : (options?.fallbackPoint?.y ?? margin);
  const anchorBottom = hasRect ? rect.bottom : anchorTop + 18;

  const maxLeft = Math.max(margin, viewport.innerWidth - barWidth - margin);
  const left = Math.max(margin, Math.min(anchorLeft, maxLeft));

  const maxTop = Math.max(margin, viewport.innerHeight - barHeight - margin);
  let top: number;
  if (anchorTop >= barHeight + margin + 8) {
    top = anchorTop - barHeight - 8;
  } else if (anchorBottom + 8 <= maxTop) {
    top = anchorBottom + 8;
  } else {
    top = maxTop;
  }

  return {
    left: Math.round(left),
    top: Math.round(Math.max(margin, Math.min(top, maxTop))),
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const SHADOW_STYLES = `
:host([hidden]) { display: none !important; }
:host {
  all: initial;
  position: fixed;
  z-index: 2147483000;
  font-family: var(--paseo-ui-font, var(--fontFamily-ui, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif));
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: optimizeLegibility;
  pointer-events: auto;
}
.shell {
  display: flex;
  flex-direction: column;
  gap: 4px;
  background: var(--colors-popover, #272A29);
  color: var(--colors-popover-foreground, var(--colors-foreground, #fafafa));
  border: 1px solid var(--colors-border-accent, rgba(250, 250, 250, 0.08));
  border-radius: 8px;
  padding: 3px;
  box-shadow: 0 4px 12px var(--shadow-md-shadow-color, rgba(0, 0, 0, 0.24)), 0 1px 2px rgba(0, 0, 0, 0.14);
  max-width: 440px;
}
.row {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-wrap: nowrap;
}
.sep {
  width: 1px;
  height: 14px;
  margin: 0 3px;
  background: var(--colors-border-accent, rgba(250, 250, 250, 0.10));
  flex-shrink: 0;
}
button {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--colors-popover-foreground, var(--colors-foreground, #fafafa));
  font-family: inherit;
  -webkit-font-smoothing: inherit;
  font-size: 12.5px;
  font-weight: 400;
  line-height: 1.25;
  letter-spacing: 0.005em;
  padding: 5px 9px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s ease, opacity 0.12s ease;
}
button:hover {
  background: var(--colors-interaction-highlight, rgba(255, 255, 255, 0.08));
}
button:active {
  opacity: 0.78;
}
button:disabled {
  opacity: 0.45;
  cursor: default;
}
button.primary {
  background: var(--colors-accent, #20744A);
  color: var(--colors-accent-foreground, #ffffff);
  font-weight: 500;
}
button.primary:hover {
  background: var(--colors-accent, #20744A);
  filter: brightness(1.08);
}
.tray {
  display: none;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  border-top: 1px solid var(--colors-border-accent, rgba(250, 250, 250, 0.07));
  padding: 4px 5px 2px;
  font-size: 11px;
  color: var(--colors-foreground-muted, #A1A5A4);
}
.tray.show {
  display: flex;
}
.tray-chips {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.chip {
  background: var(--colors-surface3, rgba(255, 255, 255, 0.08));
  color: var(--colors-foreground-muted, #A1A5A4);
  border-radius: 4px;
  padding: 2px 6px;
  font-size: 11px;
}
.tray-clear {
  font-size: 11px;
  padding: 2px 6px;
  color: var(--colors-status-danger, #d8847b);
}
.status {
  font-size: 11px;
  color: var(--colors-foreground-muted, #A1A5A4);
  padding: 2px 6px 3px;
  display: none;
}
.status.show {
  display: block;
}
.status.error {
  color: var(--colors-status-danger, #d8847b);
}
`;

export function installSelectionBar(
  client: PluginClientContext,
  options?: InstallSelectionBarOptions,
): () => void {
  const isWeb = options?.isWeb ?? true;
  if (!isWeb || typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }
  const win = window;
  const doc = document;
  if (!doc.body) return () => {};

  const t = <K extends keyof (typeof sideWorkMessages.resources.en)["bar"]>(
    key: K,
    vars?: Record<string, string | number>,
  ): string => {
    const fullKey = `bar.${key}`;
    try {
      if (client.i18n && typeof client.i18n.t === "function") {
        return (
          client.i18n.t as unknown as (
            m: typeof sideWorkMessages,
            k: string,
            o?: Record<string, unknown>,
          ) => string
        )(sideWorkMessages, fullKey, vars);
      }
    } catch {
      // Fallback to English literal below.
    }
    let template: string = sideWorkMessages.resources.en.bar[key];
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        template = template.replace(new RegExp(`{{\\s*${k}\\s*}}`, "g"), String(v));
      }
    }
    return template;
  };

  const workspaceByAgent = new Map<string, string>();
  const trays = new Map<string, SelectionTray>();
  const mounts = new Map<string, { dispose?: () => void }>();
  let storage: TrayStorage | undefined;
  try { storage = win.sessionStorage; } catch { /* restricted browser */ }
  let tray = new SelectionTray();
  let cachedServerId: string | null = null;

  const getOwnServerId = (): string | null => {
    if (cachedServerId) return cachedServerId;
    try {
      const id = client.paseo.agents.ref("_").address?.serverId ?? null;
      if (id) cachedServerId = id;
      return id;
    } catch {
      return null;
    }
  };

  const currentRoute = (): HostRouteContext => parseHostRoute(win.location);
  const isForeignHost = (): boolean => isForeignHostRoute(currentRoute(), getOwnServerId());

  const ensureTray = (agentId: string) => {
    let box = trays.get(agentId);
    if (!box) {
      let address: { serverId: string; agentId: string } | undefined;
      try {
        address = client.paseo.agents.ref(agentId).address;
      } catch {
        address = undefined;
      }
      box = new SelectionTray(address, storage);
      trays.set(agentId, box);
    }
    const mount = options?.mountTray;
    if (mount && !mounts.has(agentId)) {
      const entry: { dispose?: () => void } = {};
      mounts.set(agentId, entry);
      void resolveWorkspaceId(agentId).then((workspaceId) => {
        if (mounts.get(agentId) !== entry) return;
        if (workspaceId) entry.dispose = mount(agentId, workspaceId, box);
        else mounts.delete(agentId);
      }).catch((error) => {
        if (mounts.get(agentId) === entry) mounts.delete(agentId);
        console.warn("[side-work] Cannot mount collection", error);
      });
    }
    return box;
  };
  let currentSelection: SelectionSnapshot | null = null;
  let launching = false;
  let hideTimer: number | null = null;
  let lastMousePoint: { x: number; y: number } | null = null;

  const host = doc.createElement("div");
  host.hidden = true;
  host.setAttribute("data-side-work-bar", "true");
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>${SHADOW_STYLES}</style>
    <div class="shell">
      <div class="row">
        <button class="primary" data-act="work">${escapeHtml(t("work"))}</button>
        <button data-act="ask">${escapeHtml(t("ask"))}</button>
        <span class="sep" aria-hidden="true"></span>
        <button data-act="collect">${escapeHtml(t("collect"))}</button>
        <button data-act="quote">${escapeHtml(t("quote"))}</button>
        <button data-act="copy">${escapeHtml(t("copy"))}</button>
      </div>
      <div class="tray" data-tray>
        <div class="tray-chips" data-tray-chips></div>
        <button class="tray-clear" data-act="clear-tray">${escapeHtml(t("clearTray"))}</button>
      </div>
      <div class="status" data-status></div>
    </div>
  `;
  doc.body.appendChild(host);

  const clearButton = shadow.querySelector('[data-act="clear-tray"]');
  const trayEl = shadow.querySelector("[data-tray]");
  const trayChipsEl = shadow.querySelector("[data-tray-chips]");
  const statusEl = shadow.querySelector("[data-status]");

  const isInsideHost = (target: DomNode | null): boolean =>
    Boolean(target && (target === host || host.contains(target)));

  const renderTray = () => {
    if (clearButton) clearButton.textContent = t("clearTray");
    if (!trayEl || !trayChipsEl) return;
    if (tray.size === 0) {
      trayEl.setAttribute("class", "tray");
      trayChipsEl.innerHTML = "";
      return;
    }
    trayEl.setAttribute("class", "tray show");
    const countBadge = `<span class="chip">${escapeHtml(t("trayCount", { count: tray.size }))}</span>`;
    const labels = tray
      .list()
      .slice(-3)
      .map((item) => {
        const preview = item.sourceLabel || item.text.replace(/\s+/g, " ").slice(0, 18);
        return `<span class="chip">${escapeHtml(preview)}</span>`;
      })
      .join("");
    trayChipsEl.innerHTML = `${countBadge}${labels}`;
  };

  const setStatus = (text: string | null, isError = false) => {
    if (!statusEl) return;
    if (text) {
      statusEl.textContent = text;
      statusEl.setAttribute("class", isError ? "status show error" : "status show");
    } else {
      statusEl.textContent = "";
      statusEl.setAttribute("class", "status");
    }
  };

  const hideBar = () => {
    host.hidden = true;
    currentSelection = null;
    launching = false;
    setStatus(null);
  };

  const positionBar = (
    rect: DomRect,
    posOptions?: { expanded?: boolean; fallbackPoint?: { x: number; y: number } | null },
  ) => {
    const pos = computeBarPosition(rect, win, {
      ...posOptions,
      hasTray: tray.size > 0,
    });
    host.style.setProperty("left", `${pos.left}px`);
    host.style.setProperty("top", `${pos.top}px`);
  };

  const resolveWorkspaceId = async (
    agentId: string,
    opts?: { throwOnError?: boolean },
  ): Promise<string | null> => {
    const route = currentRoute();
    const ownServerId = getOwnServerId();
    if (isForeignHostRoute(route, ownServerId)) return null;

    const cached = workspaceByAgent.get(agentId);
    if (cached) return cached;

    const handle = client.paseo.agents.ref(agentId);
    const immediate = handle.workspaceId ?? handle.current?.()?.workspaceId ?? null;
    if (immediate) {
      workspaceByAgent.set(agentId, immediate);
      return immediate;
    }

    // A selection in this host's visible workspace already gives us the
    // destination. The service still validates it against the parent.
    if (route.workspaceId && route.serverId && route.serverId === ownServerId) return route.workspaceId;
    let refreshError: unknown = null;
    let refreshed: Awaited<ReturnType<typeof handle.refresh>> | null = null;
    try {
      refreshed = await handle.refresh();
    } catch (error) {
      refreshError = error;
    }

    const fromRefresh =
      refreshed?.agent?.workspaceId ??
      (refreshed as { workspaceId?: string | null } | null)?.workspaceId ??
      handle.workspaceId ??
      handle.current?.()?.workspaceId ??
      null;
    if (fromRefresh) {
      workspaceByAgent.set(agentId, fromRefresh);
      return fromRefresh;
    }

    if (route.workspaceId && (!route.serverId || !ownServerId || route.serverId === ownServerId)) {
      workspaceByAgent.set(agentId, route.workspaceId);
      return route.workspaceId;
    }

    if (refreshError) {
      console.warn("[side-work] Failed to resolve workspace for agent", {
        agentId,
        ownServerId,
        route,
        error: refreshError,
      });
      if (opts?.throwOnError) throw refreshError;
    }
    return null;
  };

  const launchDirect = async (mode: SideMode) => {
    if (!currentSelection || launching) return;
    const snap = currentSelection;
    const box = tray;
    const packaged = box.packageWith(snap);
    launching = true;
    setStatus(mode === "ask" ? t("statusLaunchingAsk") : t("statusLaunchingWork"));

    try {
      const workspaceId = await resolveWorkspaceId(snap.agentId, { throwOnError: true });
      if (!workspaceId) {
        if (currentSelection !== snap) return;
        setStatus(t("statusNoWorkspace"), true);
        launching = false;
        return;
      }

      if (currentSelection !== snap) return;
      // Clear the original range before focusing the new pane, never afterwards.
      win.getSelection()?.removeAllRanges();
      const ok = await applyExcerptBatch(client, box, packaged, {
        showPreview: input => {
          const preview = options?.showPreview?.(input);
          if (preview) host.hidden = true;
          return preview;
        },
        kind: "launch", workspaceId, agentId: snap.agentId, mode,
        deferPrompt: true,
        onSideChatCreated: options?.onSideChatCreated,
      });
      if (currentSelection !== snap) return;
      if (!ok) {
        host.hidden = false;
        setStatus(t("statusNoPrefill"), true);
        launching = false;
        return;
      }
      renderTray();
      hideBar();
    } catch (error) {
      if (currentSelection !== snap) return;
      const message = error instanceof Error ? error.message : String(error);
      host.hidden = false;
      setStatus(t("statusLaunchFailed", { message }), true);
      launching = false;
    }
  };

  const bindButton = (act: string, handler: () => void | Promise<void>) => {
    const btn = shadow.querySelector(`[data-act="${act}"]`);
    btn?.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      void handler();
    });
  };

  bindButton("work", () => launchDirect("work"));
  bindButton("ask", () => launchDirect("ask"));
  bindButton("collect", () => {
    if (!currentSelection || launching) return;
    const res = tray.add({
      text: currentSelection.text,
      anchor: currentSelection.anchor,
      markdownQuote: currentSelection.markdownQuote,
      sourceLabel: currentSelection.sourceLabel,
      agentId: currentSelection.agentId,
    });
    if (res.added) win.getSelection()?.removeAllRanges();
    renderTray();
    positionBar(currentSelection.rect, {
      expanded: false,
      fallbackPoint: currentSelection.fallbackPoint,
    });
    setStatus(res.added ? t("statusCollected", { count: res.count }) :
      res.full ? t("statusFull") : t("statusDuplicate"), Boolean(res.full));
  });
  bindButton("clear-tray", () => {
    if (clearButton && clearButton.textContent !== t("confirmClear")) {
      clearButton.textContent = t("confirmClear");
      return;
    }
    tray.clear();
    renderTray();
    setStatus(null);
  });
  bindButton("quote", async () => {
    if (!currentSelection || launching) return;
    const snap = currentSelection;
    const box = tray;
    const packaged = box.packageWith(snap);
    const ok = await applyExcerptBatch(client, box, packaged, {
      kind: "quote", agentId: snap.agentId,
    }).catch(() => false);
    if (currentSelection !== snap) return;
    if (!ok) {
      setStatus(t("statusNoComposer"), true);
      return;
    }
    renderTray();
    win.getSelection()?.removeAllRanges();
    hideBar();
  });
  bindButton("copy", async () => {
    if (!currentSelection || launching) return;
    if (!options?.copyText) {
      setStatus(t("statusCopyUnavailable"), true);
      return;
    }
    const snap = currentSelection;
    const box = tray;
    const packaged = box.packageWith(snap);
    try {
      await applyExcerptBatch(client, box, packaged, { kind: "copy", copyText: options.copyText });
      if (currentSelection === snap) hideBar();
    } catch {
      if (currentSelection === snap) setStatus(t("statusCopyFailed"), true);
    }
  });

  const inspectSelection = () => {
    if (launching) return;
    if (isForeignHost()) {
      hideBar();
      return;
    }
    const sel = win.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      hideBar();
      return;
    }
    const text = sel.toString().trim();
    if (text.length < 2) {
      hideBar();
      return;
    }
    const range = sel.getRangeAt(0);
    const anchor = resolveSelectionAnchor(range);
    if (!anchor || isInsideHost(anchor)) {
      hideBar();
      return;
    }
    const { agentId, sourceLabel } = resolveAgentIdForElement(anchor, doc);
    if (!agentId) {
      hideBar();
      return;
    }
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0 && !lastMousePoint) {
      hideBar();
      return;
    }

    tray = ensureTray(agentId);
    currentSelection = {
      text,
      markdownQuote: formatSelectionAsMarkdown(text, anchor, sourceLabel),
      anchor: captureOrigin(range),
      agentId,
      sourceLabel,
      rect,
      fallbackPoint: lastMousePoint,
    };
    renderTray();
    positionBar(rect, { expanded: false, fallbackPoint: lastMousePoint });
    host.hidden = false;
  };

  const onMouseUp = (event: DomEvent) => {
    if (isInsideHost(event.target)) return;
    // Paseo buttons can keep the previous native selection alive on mouseup.
    // Opening the collection must not bring the old floating toolbar back.
    if (asElement(event.target)?.closest(HOST_SELECTORS.controls)) return;
    const mouse = event as DomMouseEvent;
    if (typeof mouse.clientX === "number" && typeof mouse.clientY === "number") {
      lastMousePoint = { x: mouse.clientX, y: mouse.clientY };
    }
    if (hideTimer !== null) win.clearTimeout(hideTimer);
    hideTimer = win.setTimeout(inspectSelection, 24);
  };

  const onMouseDown = (event: DomEvent) => {
    if (isInsideHost(event.target)) return;
    if (hideTimer !== null) win.clearTimeout(hideTimer);
    if (!host.hidden) hideBar();
  };

  const onKeyUp = (event: DomEvent) => {
    const kb = event as DomKeyboardEvent;
    if (kb.key === "Escape" && !host.hidden) {
      hideBar();
      return;
    }
    if (kb.shiftKey && !launching) {
      if (hideTimer !== null) win.clearTimeout(hideTimer);
      hideTimer = win.setTimeout(inspectSelection, 30);
    }
  };

  const onScroll = (event: DomEvent) => {
    if (isInsideHost(event.target)) return;
    if (!host.hidden && !launching) {
      hideBar();
    }
  };

  // Composer pills are registered per agent. Watch tab changes only, without
  // listing historical agents or polling the daemon on timeline updates.
  const syncTabs = () => {
    if (isForeignHost()) {
      if (!host.hidden && !launching) hideBar();
      return;
    }
    const ids = new Set<string>();
    for (const tab of Array.from(doc.querySelectorAll(HOST_SELECTORS.anyAgentTab))) {
      const id = extractAgentIdFromTab(tab);
      if (id) ids.add(id);
    }
    for (const [id, entry] of mounts) {
      if (ids.has(id)) continue;
      entry.dispose?.();
      mounts.delete(id);
      workspaceByAgent.delete(id);
      if (!trays.get(id)?.size) trays.delete(id);
    }
    for (const id of ids) ensureTray(id);
  };
  const containsTab = (node: DomNode) => {
    if (node.nodeType !== 1) return false;
    const element = node as DomElement;
    return Boolean(extractAgentIdFromTab(element) || element.querySelector(HOST_SELECTORS.anyAgentTab));
  };
  const observer = options?.mountTray && win.MutationObserver ? new win.MutationObserver(records => {
    if (records.some(record => Array.from(record.addedNodes).some(containsTab) ||
        Array.from(record.removedNodes).some(containsTab))) syncTabs();
  }) : null;
  if (options?.mountTray) syncTabs();
  observer?.observe(doc.body, { childList: true, subtree: true });

  doc.addEventListener("mouseup", onMouseUp, true);
  doc.addEventListener("mousedown", onMouseDown, true);
  doc.addEventListener("keyup", onKeyUp, true);
  doc.addEventListener("scroll", onScroll, true);

  return () => {
    if (hideTimer !== null) win.clearTimeout(hideTimer);
    doc.removeEventListener("mouseup", onMouseUp, true);
    doc.removeEventListener("mousedown", onMouseDown, true);
    doc.removeEventListener("keyup", onKeyUp, true);
    doc.removeEventListener("scroll", onScroll, true);
    observer?.disconnect();
    for (const entry of mounts.values()) entry.dispose?.();
    mounts.clear();
    trays.clear();
    host.remove();
  };
}

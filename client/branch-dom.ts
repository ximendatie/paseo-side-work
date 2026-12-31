import type { DomRect } from "./selection-bar";
import { HOST_SELECTORS as H } from "./selection-bar";
import { findTextAnchor } from "./text-anchor";
import type { SelectedExcerpt } from "../shared/contracts";

// This part runs only in a desktop/web client. Keep the native plugin build
// independent of lib.dom and never hold React nodes across a navigation.
interface TextNode { readonly data: string }
interface Range {
  setStart(n: TextNode, i: number): void;
  setEnd(n: TextNode, i: number): void;
  getBoundingClientRect(): DomRect;
}
export interface Element {
  readonly previousElementSibling: Element | null;
  readonly parentElement: Element | null;
  readonly isConnected: boolean;
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly scrollHeight: number;
  readonly childElementCount: number;
  scrollTop: number;
  hidden: boolean;
  textContent: string | null;
  className: string;
  innerHTML: string;
  title: string;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  closest(selector: string): Element | null;
  querySelector(selector: string): Element | null;
  querySelectorAll(selector: string): ArrayLike<Element>;
  getBoundingClientRect(): DomRect;
  contains(el: Element): boolean;
  attachShadow(init: { mode: "open" }): Element;
  append(...children: Element[]): void;
  prepend(el: Element): void;
  before(el: Element): void;
  remove(): void;
  dispatchEvent(event: unknown): void;
  click(): void;
  onclick: (event: { stopPropagation(): void; preventDefault(): void }) => void;
}
interface Browser {
  location: { pathname: string; hash: string };
  document: {
    body: Element;
    head: Element;
    createElement(tag: string): Element;
    createRange(): Range;
    createTreeWalker(el: Element, show: number): { nextNode(): TextNode | null };
  };
  MutationObserver: new (fn: () => void) => {
    observe(el: Element, options: object): void;
    disconnect(): void;
  };
  CSS?: { highlights?: Map<string, unknown> };
  WheelEvent?: new (name: string, data: { deltaY: number }) => unknown;
  Event: new (name: string) => unknown;
  Highlight?: new (range: Range) => unknown;
}
export const browser = globalThis as unknown as Browser;
export const all = (el: Element, selector: string) => Array.from(el.querySelectorAll(selector));
export function element(tag: string, className = "", text?: string) {
  const el = browser.document.createElement(tag);
  el.className = className;
  if (text) el.textContent = text;
  return el;
}

export function visibleChats() {
  return all(browser.document.body, H.scroll).flatMap(scroll => {
    if (!scroll.clientWidth) return [];
    const pane = scroll.closest(H.pane);
    const tab = pane?.querySelector(H.activeAgentTab)?.getAttribute(H.testId);
    const agent = scroll.closest(H.agentSurface)?.getAttribute(H.agentIdAttr)
      || tab?.slice(H.agentTabPrefix.length);
    if (!pane || !agent) return [];
    const composer = all(pane, H.composer).find(el => el.clientWidth);
    return [{ scroll, agent, composer }];
  });
}

function rangeFor(body: Element, origin: SelectedExcerpt): Range | undefined {
  const offsets = findTextAnchor(body.textContent ?? "", origin);
  if (!offsets) return;
  const doc = browser.document;
  const range = doc.createRange();
  const walker = doc.createTreeWalker(body, 4); // SHOW_TEXT
  let node, pos = 0;
  while ((node = walker.nextNode())) {
    const next = pos + node.data.length;
    if (pos <= offsets.start && offsets.start < next) range.setStart(node, offsets.start - pos);
    if (offsets.end <= next) {
      range.setEnd(node, offsets.end - pos);
      return range;
    }
    pos = next;
  }
}

// Paseo follows new tool output until it sees an upward scroll intent. Pair
// the jump with the non-bubbling event on this scroller only, or the next
// streamed token can immediately pull the reader back to the end of the chat.
function jump(scroll: Element, top: number) {
  if (top < scroll.scrollTop && browser.WheelEvent) {
    scroll.dispatchEvent(new browser.WheelEvent("wheel", { deltaY: top - scroll.scrollTop }));
  }
  scroll.scrollTop = top;
  scroll.dispatchEvent(new browser.Event("scroll"));
}

const highlightKey = "side-work-origin";
export function createLocator(onMiss: () => void) {
  let generation = 0;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    generation++;
    clearTimeout(expiry);
    browser.CSS?.highlights?.delete(highlightKey);
  };

  // A direct message jump isn't exposed by the SDK. Walk overlapping viewports
  // only for an explicit jump. Never fall back to another message with the same text.
  async function locate(parent: string, origin?: SelectedExcerpt) {
    clear();
    if (!origin) return;
    const current = generation;
    const id = origin.anchor?.messageId;
    let original: number | undefined;
    let last: number | undefined;
    let direction = -1;
    let stalled = 0;
    for (let attempt = 0; attempt < 48; attempt++) {
      await new Promise(r => setTimeout(r, 85));
      if (current !== generation) return;
      const scroll = visibleChats().find(v => v.agent === parent)?.scroll;
      if (!scroll) {
        if (original !== undefined) return;
        continue;
      }
      const rows = all(scroll, H.historyRow);
      if (!rows.length) continue;
      const row = rows.find(e => e.getAttribute(H.messageId) === id);
      const body = row?.querySelector(H.messageText);
      const range = body && rangeFor(body, origin);
      if (range) {
        const rect = range.getBoundingClientRect();
        jump(scroll, scroll.scrollTop + rect.top - scroll.getBoundingClientRect().top - scroll.clientHeight * .33);
        if (browser.Highlight && browser.CSS?.highlights) {
          browser.CSS.highlights.set(highlightKey, new browser.Highlight(range));
          expiry = setTimeout(clear, 3500);
        }
        return;
      }
      if (!id || body) break;
      original ??= scroll.scrollTop;
      if (last !== undefined && Math.abs(last - scroll.scrollTop) < 1) stalled++;
      else stalled = 0;
      if (stalled >= 3 || (attempt === 28 && direction < 0)) {
        if (direction > 0 || original + scroll.clientHeight >= scroll.scrollHeight - 1) break;
        direction = 1;
        stalled = 0;
        scroll.scrollTop = original;
      }
      last = scroll.scrollTop;
      jump(scroll, scroll.scrollTop + direction * scroll.clientHeight * .82);
    }
    const scroll = visibleChats().find(v => v.agent === parent)?.scroll;
    if (scroll && original !== undefined) scroll.scrollTop = original;
    onMiss();
  }
  return { locate, clear };
}

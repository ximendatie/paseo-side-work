import assert from "node:assert/strict";
import test from "node:test";
import {
  captureOrigin,
  computeBarPosition,
  formatSelectionAsMarkdown,
  HOST_SELECTORS,
  inferCodeLanguage,
  isForeignHostRoute,
  isSelectableSurface,
  parseHostRoute,
  resolveAgentIdForElement,
  resolveSelectionAnchor,
  type DomDocument,
  type DomElement,
  type DomNode,
} from "../client/selection-bar.ts";

interface MockElSpec {
  matches?: string[];
  attrs?: Record<string, string>;
  textContent?: string;
  parent?: MockEl | null;
  children?: MockEl[];
}

class MockEl implements DomElement {
  readonly nodeType = 1;
  readonly isConnected = true;
  readonly style = { setProperty: () => {} };
  textContent: string | null;
  innerHTML = "";
  hidden = false;
  parentElement: DomElement | null;
  private readonly matchList: Set<string>;
  private readonly attrs: Record<string, string>;
  private readonly children: MockEl[];

  constructor(spec: MockElSpec = {}) {
    this.matchList = new Set(spec.matches ?? []);
    this.attrs = { ...(spec.attrs ?? {}) };
    this.textContent = spec.textContent ?? null;
    this.parentElement = spec.parent ?? null;
    this.children = spec.children ?? [];
    for (const child of this.children) {
      child.parentElement = this;
    }
  }

  private matchesSelector(selector: string): boolean {
    if (this.matchList.has(selector)) return true;
    return selector
      .split(",")
      .map((part) => part.trim())
      .some((part) => this.matchList.has(part));
  }

  closest(selector: string): DomElement | null {
    let cur: MockEl | null = this;
    while (cur) {
      if (cur.matchesSelector(selector)) return cur;
      cur = cur.parentElement as MockEl | null;
    }
    return null;
  }

  querySelector(selector: string): DomElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): ArrayLike<DomElement> {
    const out: DomElement[] = [];
    const walk = (node: MockEl) => {
      for (const child of node.children) {
        if (child.matchesSelector(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }

  appendChild<T extends DomNode>(child: T): T {
    return child;
  }

  contains(node: DomNode | null): boolean {
    let cur: DomNode | null = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  remove(): void {}
  attachShadow(): never {
    throw new Error("not used in unit test");
  }
  focus(): void {}
  addEventListener(): void {}
  removeEventListener(): void {}
}

test("resolveSelectionAnchor supports cross-message selection and rejects editable inputs", () => {
  const pane = new MockEl({ matches: [HOST_SELECTORS.pane] });
  const chatScroll = new MockEl({
    matches: ['[data-testid="agent-chat-scroll"]'],
    parent: pane,
  });
  const msgParagraph = new MockEl({ parent: chatScroll });
  const textNode: DomNode = {
    nodeType: 3,
    parentElement: msgParagraph,
    isConnected: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  // commonAncestorContainer is `pane` (above chatScroll), while startContainer is inside chatScroll
  const anchor = resolveSelectionAnchor({
    commonAncestorContainer: pane,
    startContainer: textNode,
    endContainer: msgParagraph,
    getBoundingClientRect: () => ({ left: 10, top: 10, right: 50, bottom: 30, width: 40, height: 20 }),
  });
  assert.equal(anchor, msgParagraph);

  // Editable textarea inside chat must be ignored
  const textarea = new MockEl({ matches: ["textarea"], parent: chatScroll });
  assert.equal(isSelectableSurface(textarea), false);
});

test("resolveAgentIdForElement handles split panes, single-tab panes, file labels, and terminal panes", () => {
  const leftActiveTab = new MockEl({
    matches: [HOST_SELECTORS.activeAgentTab, HOST_SELECTORS.anyAgentTab, HOST_SELECTORS.selectedTab],
    attrs: { "data-testid": "workspace-tab-agent_main_1", "aria-selected": "true" },
  });
  const leftChat = new MockEl({ matches: ['[data-testid="agent-chat-scroll"]'] });
  const leftPane = new MockEl({
    matches: [HOST_SELECTORS.pane, HOST_SELECTORS.focusedPane],
    children: [leftActiveTab, leftChat],
  });

  const rightFileTab = new MockEl({
    matches: [HOST_SELECTORS.selectedTab],
    attrs: {
      "data-testid": "workspace-tab-file_hash123",
      title: "server/side-service.ts",
    },
    textContent: "side-service.ts",
  });
  const rightFileContent = new MockEl({ matches: [HOST_SELECTORS.filePane] });
  const rightPane = new MockEl({
    matches: [HOST_SELECTORS.pane],
    children: [rightFileTab, rightFileContent],
  });

  const termTab = new MockEl({
    matches: [HOST_SELECTORS.selectedTab],
    attrs: { "data-testid": "workspace-tab-terminal_t1" },
  });
  const termSurface = new MockEl({ matches: [HOST_SELECTORS.terminal] });
  const termPane = new MockEl({
    matches: [HOST_SELECTORS.pane],
    children: [termTab, termSurface],
  });

  const docRoot = new MockEl({ children: [leftPane, rightPane, termPane] });
  const mockDoc: Pick<DomDocument, "querySelector" | "querySelectorAll"> = {
    querySelector: (s) => docRoot.querySelector(s),
    querySelectorAll: (s) => docRoot.querySelectorAll(s),
  };

  assert.deepEqual(resolveAgentIdForElement(leftChat, mockDoc), {
    agentId: "main_1",
  });

  assert.deepEqual(resolveAgentIdForElement(rightFileContent, mockDoc), {
    agentId: "main_1",
    sourceLabel: "server/side-service.ts",
  });

  assert.deepEqual(resolveAgentIdForElement(termSurface, mockDoc), {
    agentId: "main_1",
    sourceLabel: "Terminal",
  });
});

test("formatSelectionAsMarkdown formats chat quotes, code blocks, file excerpts, and terminal output", () => {
  const chatEl = new MockEl({ matches: ['[data-testid="agent-chat-scroll"]'] });
  assert.equal(formatSelectionAsMarkdown("hello\nworld", chatEl), "> hello\n> world");

  const codeEl = new MockEl({
    matches: [HOST_SELECTORS.codeBlock],
    attrs: { [HOST_SELECTORS.codeLangAttr]: "ts" },
  });
  assert.equal(formatSelectionAsMarkdown("const x = 1;", codeEl), "```ts\nconst x = 1;\n```");

  const fileEl = new MockEl({ matches: [HOST_SELECTORS.filePane] });
  assert.equal(
    formatSelectionAsMarkdown("def run(): pass", fileEl, "scripts/check.py"),
    "`scripts/check.py`\n```python\ndef run(): pass\n```",
  );

  const termEl = new MockEl({ matches: [HOST_SELECTORS.terminal] });
  assert.equal(
    formatSelectionAsMarkdown("npm ERR! code 1", termEl, "Terminal"),
    "`Terminal`\n```sh\nnpm ERR! code 1\n```",
  );
  assert.equal(inferCodeLanguage("foo.tsx"), "tsx");
});

test("computeBarPosition clamps expanded bar within viewport and falls back to mouse point for 0x0 rects", () => {
  const viewport = { innerWidth: 1200, innerHeight: 700 };

  // Selection near bottom edge: expanded bar must remain visible inside viewport (top <= 700 - 196 - 12 = 492)
  const nearBottom = computeBarPosition(
    { left: 1050, top: 660, right: 1180, bottom: 685, width: 130, height: 25 },
    viewport,
    { expanded: true },
  );
  assert.ok(nearBottom.left <= viewport.innerWidth - 380 - 12);
  assert.ok(nearBottom.top <= viewport.innerHeight - 196 - 12);
  assert.ok(nearBottom.top >= 12);

  // Zero-sized rect (e.g., xterm canvas overlay) falls back to mouseup coordinates
  const zeroRect = computeBarPosition(
    { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
    viewport,
    { expanded: false, fallbackPoint: { x: 420, y: 300 } },
  );
  assert.equal(zeroRect.left, 420);
  assert.equal(zeroRect.top, 244);
});

test("SelectionTray collects, deduplicates, caps at MAX_TRAY_ITEMS, and packages excerpts with current selection", async () => {
  const { MAX_TRAY_ITEMS, SelectionTray } = await import("../client/selection-bar.ts");
  const tray = new SelectionTray();

  assert.deepEqual(
    tray.add({
      text: "Error: ECONNRESET",
      markdownQuote: "`Terminal`\n```sh\nError: ECONNRESET\n```",
      sourceLabel: "Terminal",
      agentId: "agent_1",
    }),
    { added: true, count: 1 },
  );

  // Duplicate text is ignored
  assert.deepEqual(
    tray.add({
      text: "Error: ECONNRESET",
      markdownQuote: "`Terminal`\n```sh\nError: ECONNRESET\n```",
      sourceLabel: "Terminal",
      agentId: "agent_1",
    }),
    { added: false, count: 1 },
  );

  const packaged = tray.packageWith({
    text: "const timeout = 50;",
    markdownQuote: "`src/redis.ts`\n```ts\nconst timeout = 50;\n```",
    sourceLabel: "src/redis.ts",
    agentId: "agent_1",
  });
  assert.equal(packaged.excerpts.length, 2);
  assert.equal(packaged.excerpts[0]!.sourceLabel, "Terminal");
  assert.equal(packaged.excerpts[1]!.sourceLabel, "src/redis.ts");
  assert.match(packaged.combinedMarkdown, /\*\*Excerpt 1 \(Terminal\)\*\*/);
  assert.match(packaged.combinedMarkdown, /\*\*Excerpt 2 \(src\/redis\.ts\)\*\*/);

  // Cap at MAX_TRAY_ITEMS
  for (let i = 0; i < MAX_TRAY_ITEMS + 3; i += 1) {
    tray.add({
      text: `snippet-${i}`,
      markdownQuote: `> snippet-${i}`,
      agentId: "agent_1",
    });
  }
  assert.equal(tray.size, MAX_TRAY_ITEMS);
  tray.clear();
  assert.equal(tray.size, 0);
});

test("parseHostRoute and isForeignHostRoute isolate multi-host selections and extract same-host workspace fallback", () => {
  const wsRoute = parseHostRoute({ pathname: "/h/srv_exampleMain/workspace/wks_exampleProject" });
  assert.deepEqual(wsRoute, {
    serverId: "srv_exampleMain",
    workspaceId: "wks_exampleProject",
  });
  assert.equal(isForeignHostRoute(wsRoute, "srv_exampleMain"), false);
  assert.equal(isForeignHostRoute(wsRoute, "srv_exampleOther"), true);
  assert.equal(isForeignHostRoute(wsRoute, null), false);

  const hashRoute = parseHostRoute({ pathname: "/", hash: "#/h/srv_1%20a/workspace/wks_2%2Fb" });
  assert.deepEqual(hashRoute, {
    serverId: "srv_1 a",
    workspaceId: "wks_2/b",
  });

  const agentOnlyRoute = parseHostRoute({ pathname: "/h/srv_exampleOther/agent/ag_123" });
  assert.deepEqual(agentOnlyRoute, {
    serverId: "srv_exampleOther",
    workspaceId: null,
  });
  assert.equal(isForeignHostRoute(agentOnlyRoute, "srv_exampleMain"), true);

  assert.deepEqual(parseHostRoute({ pathname: "/settings" }), {
    serverId: null,
    workspaceId: null,
  });
});

test("a selection attaches to the exact message and stays unanchored across messages", () => {
  const start = new MockEl({});
  const end = new MockEl({});
  const body = new MockEl({ matches: [HOST_SELECTORS.messageText], children: [start], textContent: "one two one" });
  new MockEl({ matches: [HOST_SELECTORS.historyRow], children: [body], attrs: { "data-message-id": "m" } });
  const range = {
    commonAncestorContainer: body, startContainer: start, startOffset: 8, endContainer: start, endOffset: 11,
    cloneRange() {
      let offset = 0;
      return {
        selectNodeContents() {}, setEnd(_node: unknown, at: number) { offset = at; },
        toString: () => body.textContent!.slice(0, offset),
      };
    },
    getBoundingClientRect() { throw new Error("geometry is not needed"); },
  };
  assert.deepEqual(captureOrigin(range), { messageId: "m", before: "onetwo", after: "", occurrence: 1 });
  assert.equal(captureOrigin({ ...range, endContainer: end }), undefined);
});

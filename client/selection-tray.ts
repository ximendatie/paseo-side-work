import type { SelectedExcerpt } from "../shared/contracts";

export interface CollectedExcerpt {
  readonly id: string;
  readonly text: string;
  readonly markdownQuote: string;
  readonly sourceLabel?: string;
  readonly agentId: string;
  readonly anchor?: SelectedExcerpt["anchor"];
}

export const MAX_TRAY_ITEMS = 8;

export interface TrayStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

type Clip = Omit<CollectedExcerpt, "id">;

export class SelectionTray {
  private items: readonly CollectedExcerpt[] = [];
  private seq = 0;
  private listeners = new Set<() => void>();
  private storage?: TrayStorage;
  private key: string;
  private owner?: string;

  constructor(address?: { serverId: string; agentId: string }, storage?: TrayStorage) {
    this.owner = address?.agentId;
    this.key = `side-work:tray:v1:${address?.serverId}:${address?.agentId}`;
    if (!address || !storage) return;

    try {
      const data: unknown = JSON.parse(storage.getItem(this.key) ?? "[]");
      if (!Array.isArray(data)) throw new Error("Invalid tray data");
      for (const item of data.slice(0, MAX_TRAY_ITEMS)) {
        if (item?.agentId !== this.owner || typeof item.text !== "string" ||
            typeof item.markdownQuote !== "string" ||
            (item.sourceLabel !== undefined && typeof item.sourceLabel !== "string")) continue;
        this.add(item);
      }
    } catch {
      // Storage may be disabled or contain an invalid snapshot.
    }
    this.storage = storage;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  list = (): readonly CollectedExcerpt[] => this.items;

  private update(items: readonly CollectedExcerpt[]): void {
    this.items = items;
    try {
      if (items.length) this.storage?.setItem(this.key, JSON.stringify(items));
      else this.storage?.removeItem(this.key);
    } catch {
      // Never restore stale excerpts if the window has run out of storage.
      try { this.storage?.removeItem(this.key); } catch { /* memory only */ }
    }
    for (const listener of this.listeners) listener();
  }

  add(input: Clip): { added: boolean; count: number; full?: boolean } {
    const text = input.text.trim();
    if (!text || (this.owner && this.owner !== input.agentId) ||
        this.items.some((item) => item.text === text)) {
      return { added: false, count: this.size };
    }
    if (this.size >= MAX_TRAY_ITEMS) return { added: false, count: this.size, full: true };
    const { agentId, markdownQuote, sourceLabel } = input;
    this.update([...this.items, { id: `ex-${++this.seq}`, text, agentId, markdownQuote, sourceLabel, anchor: input.anchor }]);
    return { added: true, count: this.size };
  }

  move(id: string, offset: -1 | 1): void {
    const from = this.items.findIndex((item) => item.id === id);
    const to = from + offset;
    if (from < 0 || to < 0 || to >= this.size) return;
    const items = [...this.items];
    [items[from], items[to]] = [items[to], items[from]];
    this.update(items);
  }

  remove(...ids: string[]): void {
    const next = this.items.filter(item => !ids.includes(item.id));
    if (next.length !== this.size) this.update(next);
  }

  clear(): void {
    if (this.size) this.update([]);
  }

  get size(): number {
    return this.items.length;
  }

  /**
   * Packages all tray items together with an optional active selection (deduplicated).
   */
  packageWith(current: Clip | null, selected?: ReadonlySet<string>): {
    ids: string[];
    excerpts: SelectedExcerpt[];
    combinedMarkdown: string;
  } {
    const included = this.items.filter(item => !selected || selected.has(item.id));
    const combined: Clip[] = [...included];
    if (current && (!this.owner || this.owner === current.agentId)) {
      const clean = current.text.trim();
      if (clean && !combined.some((item) => item.text === clean)) {
        combined.push({ ...current, text: clean });
      }
    }

    const excerpts: SelectedExcerpt[] = combined.map((item) => ({
      text: item.text,
      sourceLabel: item.sourceLabel,
      ...(item.anchor && { anchor: item.anchor }),
    }));

    const combinedMarkdown =
      combined.length <= 1
        ? (combined[0]?.markdownQuote ?? "")
        : combined
            .map((item, idx) => {
              const title = item.sourceLabel
                ? `**Excerpt ${idx + 1} (${item.sourceLabel})**`
                : `**Excerpt ${idx + 1}**`;
              return `${title}\n${item.markdownQuote}`;
            })
            .join("\n\n");

    return { ids: included.map(item => item.id), excerpts, combinedMarkdown };
  }
}

// Private to a single opening tab. Never persist a draft, a pending send or an
// excerpt in workspace layout params. React can remount the panel mid-launch.
export interface OpeningSnapshot {
  text: string;
  selection: { start: number; end: number };
  quoted: boolean;
  queued: boolean;
  composing: boolean;
  failed: boolean;
}

export class OpeningDraft {
  private state: OpeningSnapshot = {
    text: "", selection: { start: 0, end: 0 }, quoted: true, queued: false,
    composing: false, failed: false,
  };
  private readonly listeners = new Set<() => void>();
  private touched = 0;
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private patch(change: Partial<OpeningSnapshot>) {
    this.state = { ...this.state, ...change };
    for (const notify of this.listeners) notify();
  }

  private range(text: string, start: number, end: number) {
    const left = Math.max(0, Math.min(start, text.length));
    return { start: left, end: Math.max(left, Math.min(end, text.length)) };
  }

  edit(text: string, start: number, end: number) {
    if (this.state.queued) return;
    this.touched = Date.now();
    this.patch({ text, selection: this.range(text, start, end) });
  }
  select(start: number, end: number) {
    if (this.state.queued) return;
    const selection = this.range(this.state.text, start, end);
    if (selection.start !== this.state.selection.start || selection.end !== this.state.selection.end) {
      this.patch({ selection });
    }
  }
  compose(active: boolean) {
    if (this.state.queued) return;
    this.touched = Date.now();
    this.patch({ composing: active });
  }
  removeQuote() {
    if (!this.state.queued) this.patch({ quoted: false });
  }
  queue() {
    if (!this.state.text.trim() || this.state.composing || this.state.queued || this.state.failed) return;
    this.patch({ queued: true });
  }
  cancelSend() {
    this.patch({ queued: false });
  }
  fail() {
    this.patch({ failed: true, queued: false, composing: false });
  }

  // Never replace an IME's marked text. Wait for a brief pause in typing so
  // focus does not move between two keys in a burst. No delay for empty drafts.
  async settle(isOpen: () => boolean) {
    while (isOpen() && !this.state.queued && !this.state.failed &&
      (this.state.composing || Date.now() - this.touched < 140)) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
}

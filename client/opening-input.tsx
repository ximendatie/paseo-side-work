import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "@getpaseo/plugin/client";
import { copyText } from "@getpaseo/plugin/client/ui";
import { sideWorkMessages } from "./i18n";
import type { LaunchSideChatInput } from "./actions";
import type { OpeningDraft } from "./opening-draft";

// Web-only draft editor. The host supplies the real chat, timeline and all sends.
interface Field {
  value: string;
  selectionStart: number;
  selectionEnd: number;
  focus(): void;
  setSelectionRange(start: number, end: number): void;
}

const css = `
[data-side-work-opening] {
  --ink:var(--colors-foreground,#fafafa); --muted:var(--colors-foreground-muted,#a1a5a4);
  --accent:var(--colors-accent,#20744a); --mark:color-mix(in srgb,var(--accent) 60%,var(--ink));
  display:flex;flex:1;flex-direction:column;min-height:0;min-width:0;color:var(--muted);
  font:12px/1.5 var(--paseo-ui-font,system-ui,sans-serif);-webkit-font-smoothing:antialiased;
}
[data-side-work-opening] * {box-sizing:border-box}
[data-side-work-opening] header {display:flex;align-items:center;gap:7px;padding:9px 16px;
  border-bottom:1px solid var(--colors-border-accent,#8883)}
[data-side-work-opening] b {color:var(--ink);font-weight:500}
[data-side-work-opening] section {margin:auto auto 16px;width:min(836px,100%);padding:0 16px}
[data-side-work-opening] article {padding:16px 16px 11px;border-radius:16px;border:1px solid var(--colors-border-accent,#8883);
  background:var(--colors-surface,color-mix(in srgb,var(--ink) 4%,transparent))}
[data-side-work-opening] blockquote {display:flex;align-items:flex-start;justify-content:space-between;gap:8px;
  border-left:3px solid var(--mark);border-radius:6px;margin:0 0 10px;padding:7px 8px 7px 10px;
  background:color-mix(in srgb,var(--accent) 15%,transparent)}
[data-side-work-opening] blockquote small {color:var(--mark);font-size:11px;font-weight:550}
[data-side-work-opening] .sw-excerpts {max-height:min(136px,23vh);overflow:auto;flex:1}
[data-side-work-opening] .sw-excerpts div div {font-size:13px;line-height:19px;color:var(--ink);
  display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}
[data-side-work-opening] textarea {display:block;resize:none;width:100%;min-height:48px;max-height:26vh;
  font:inherit;font-size:15px;line-height:21px;background:transparent;color:var(--ink);padding:0;outline:none;
  border:0;field-sizing:content}
[data-side-work-opening] textarea::placeholder {color:var(--muted);opacity:.78}
[data-side-work-opening] footer {display:flex;gap:10px;align-items:center;justify-content:space-between;padding-top:6px}
[data-side-work-opening] button {padding:4px 6px;font:inherit;cursor:pointer;color:inherit;background:none;
  display:flex;align-items:center;justify-content:center;border:0;border-radius:6px;flex:none}
[data-side-work-opening] button:hover {background:var(--colors-surface-hover,#8882);color:var(--ink)}
[data-side-work-opening] .sw-submit {background:var(--accent);border-radius:50%;color:#fff;width:30px;height:30px}
[data-side-work-opening] button:disabled {opacity:.42;cursor:default}
`;

export function OpeningInput({ input, draft }: { input: LaunchSideChatInput; draft: OpeningDraft }) {
  const { t } = useTranslation(sideWorkMessages);
  const state = useSyncExternalStore(draft.subscribe, draft.getSnapshot);
  const ref = useRef<Field | null>(null);
  const [copied, setCopied] = useState(false);
  const origins = input.selectedExcerpts ?? [{ text: input.selectedText, sourceLabel: input.sourceLabel }];
  const restore = () => {
    const { selection } = draft.getSnapshot();
    ref.current?.focus();
    ref.current?.setSelectionRange(selection.start, selection.end);
  };
  useLayoutEffect(() => {
    restore();
    return () => { if (draft.getSnapshot().composing) draft.compose(false); };
  }, [draft]);
  const sync = (field: Field) => draft.edit(field.value, field.selectionStart, field.selectionEnd);
  const cancel = () => { draft.cancelSend(); restore(); };
  const status = state.failed ? t("bar.openingFailed") : t("bar.opening");
  return (
    <div data-side-work-opening="">
      <style>{css}</style>
      <header><b>{t(input.mode === "ask" ? "bar.ask" : "bar.work")}</b><span>·</span><span role="status">{status}</span></header>
      <section>
        <article>
          {state.quoted && <blockquote>
            <div className="sw-excerpts">
              {origins.map((o, i) => <div key={i} title={o.text}>
                <small>{o.sourceLabel || t("bar.branchQuote")}{origins.length > 1 ? " · " + (i + 1) : ""}</small>
                <div>{o.text}</div>
              </div>)}
            </div>
            <button type="button" aria-label={t("bar.remove") + " · " + t("bar.branchQuote")}
              disabled={state.queued} onClick={() => { draft.removeQuote(); restore(); }}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M6 6l12 12M6 18 18 6" /></svg>
            </button>
          </blockquote>}
          <textarea ref={el => { ref.current = el as unknown as Field | null; }}
            rows={2} defaultValue={state.text} readOnly={state.queued} dir="auto"
            aria-label={t("bar.openingHint")} placeholder={t("bar.openingHint")}
            onChange={e => { setCopied(false); sync(e.currentTarget as unknown as Field); }}
            onSelect={e => {
              const el = e.currentTarget as unknown as Field;
              draft.select(el.selectionStart, el.selectionEnd);
            }}
            onCompositionStart={() => draft.compose(true)}
            onCompositionEnd={e => { sync(e.currentTarget as unknown as Field); draft.compose(false); }}
            onKeyDown={e => {
              const key = e.nativeEvent as unknown as { isComposing?: boolean; keyCode?: number };
              if (key.isComposing || key.keyCode === 229 || draft.getSnapshot().composing) return;
              if (state.queued && e.key === "Escape") {
                e.stopPropagation(); e.preventDefault(); cancel();
              } else if (e.key === "Enter" && !e.shiftKey && !e.altKey && !state.failed) {
                e.stopPropagation(); e.preventDefault();
                if (!e.repeat) draft.queue();
              }
            }}
          />
          <footer>
            <span role="status">{state.queued ? t("bar.openingQueued") : t("bar.openingKeys")}</span>
            {state.failed ? <button type="button" onClick={() => {
              void copyText(state.text).then(() => setCopied(true)).catch(restore);
            }}>{copied ? t("bar.copied") : t("bar.copy")}</button> :
            state.queued ? <button type="button" onClick={cancel}>{t("bar.undoSend")}</button> :
              <button className="sw-submit" type="button" aria-label={t("bar.openingSend")}
                disabled={!state.text.trim() || state.composing} onClick={() => draft.queue()}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12l7-7 7 7M12 19V5" /></svg>
              </button>}
          </footer>
        </article>
      </section>
    </div>
  );
}

// All rules here live in plugin-owned shadow roots, except for the native
// attachment we temporarily supersede and the range in the source message.
export const pageStyle = `
  [data-side-work-original] { display: none !important }
  [data-side-work-ui] { min-width: 0; flex: none; max-width: 100%; }
  [data-side-work-ui="sent"] { align-self: stretch; }
  [data-side-work-ui="restored"] { margin-bottom: 9px; }
  ::highlight(side-work-origin) {
    background-color: color-mix(in srgb, var(--colors-accent, #20744a) 56%, transparent);
    color: var(--colors-foreground, inherit);
  }
`;

export const branchStyle = `
:host {
  --ink: var(--colors-foreground, #fafafa);
  --muted: var(--colors-foreground-muted, #a1a5a4);
  --line: var(--colors-border-accent, #8883);
  --accent: var(--colors-accent, #20744a);
  --wash: color-mix(in srgb, var(--accent) 15%, transparent);
  --mark: color-mix(in srgb, var(--accent) 60%, var(--ink));
  display:block; font: 12px/1.5 var(--paseo-ui-font, system-ui, sans-serif);
  color:var(--muted); -webkit-font-smoothing:antialiased;
}
* { box-sizing:border-box; min-width:0 }
[hidden] { display:none!important }
button {
  appearance:none; background:none; border:0; padding:3px 5px; display:flex;
  align-items:center; gap:6px; font:inherit; text-align:left; cursor:pointer;
  color:inherit; border-radius:6px; white-space:nowrap;
}
button:hover,button[aria-expanded=true] { background:var(--colors-surface-hover,#8882); color:var(--ink) }
button:focus-visible { outline:2px solid var(--mark); outline-offset:-1px }
svg { flex:none; display:block }
.clip { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.head { padding:6px 11px; border-bottom:1px solid var(--line) }
.row { display:flex; align-items:center; gap:6px; justify-content:space-between; flex-wrap:wrap }
.from { flex:1 1 110px; gap:5px }
.from .clip { color:var(--ink); font-weight:500 }
.scope { gap:5px; margin-left:auto }
.scope[aria-expanded=true] svg { transform:rotate(180deg) }
.dot { width:6px; height:6px; border-radius:50%; flex:none; background:var(--mark) }
.more { margin:5px; padding-top:8px; border-top:1px solid var(--line); max-height:175px; overflow:auto }
.fact { color:var(--ink); font-variant-numeric:tabular-nums; margin-bottom:3px }
.more button { width:100%; margin-top:4px }
.quote { display:flex; align-items:flex-start; border-radius:7px; overflow:hidden;
  padding:7px 8px 7px 0; gap:4px; background:var(--wash); position:relative }
.quote:before { content:""; position:absolute; inset:4px auto 4px 0; width:3px; border-radius:4px; background:var(--mark) }
.lines { flex:1; padding-left:7px; max-height:136px; overflow:auto }
.line { width:100%; flex-direction:column; align-items:flex-start; gap:2px; padding:0 5px; white-space:normal }
.line + .line { margin-top:6px }
.caption { font-size:11px; display:flex; align-items:center; gap:5px; color:var(--mark); font-weight:550 }
.excerpt { color:var(--ink); font-size:13px; line-height:19px; display:-webkit-box;
  -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; overflow-wrap:anywhere }
.sent { background:color-mix(in srgb, var(--ink) 6%, transparent); padding-right:6px }
.sent .excerpt { font-size:12px; line-height:18px; opacity:.9 }
.remove { padding:4px; flex:none }
.link { margin:6px 0 2px; color:var(--mark); background:var(--wash); border-radius:6px; padding:3px 8px; font-weight:500 }
.list { padding:4px; border-radius:8px; border:1px solid var(--line); background:var(--colors-popover,#272a29); max-height:160px; overflow:auto }
.list button { width:100%; padding:6px; color:var(--ink) }
.time { margin-left:auto; color:var(--muted); font-size:11px }
.toast { position:fixed; z-index:2147483600; left:50%; transform:translateX(-50%); bottom:30px; max-width:90vw;
  padding:8px 14px; border-radius:8px; background:var(--colors-popover,#272a29); color:var(--ink); box-shadow:0 4px 16px #0003 }
`;

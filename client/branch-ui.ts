import type { PluginText } from "@getpaseo/plugin";
import type { PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import { QUOTE_IDS_KEY, type SelectedExcerpt, type SideChatMetadata } from "../shared/contracts";
import { quoteItem } from "../shared/branch-quote";
import { HOST_SELECTORS as H, parseHostRoute, isForeignHostRoute } from "./selection-bar";
import { sideWorkMessages as messages } from "./i18n";
import { resolveParentTabAction } from "./actions";
import { all, browser, createLocator, element, visibleChats, type Element } from "./branch-dom";
import { branchStyle, pageStyle } from "./branch-style";

type Branch = { id: string; meta: SideChatMetadata };
type Mount = { key: string; host: Element; remove(): void };

const paths = {
  branch: "M6 3v12m0 0a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm0 0c0-7 12 0 12-7m0 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  open: "M6 18 18 6M7 6h11v11",
  down: "m6 9 6 6 6-6",
  close: "M6 6l12 12M6 18 18 6",
};
function icon(name: keyof typeof paths, size = 14) {
  const wrap = element("span");
  // Only fixed SVG paths. Titles and excerpts always use textContent.
  wrap.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
  return wrap;
}
function button(cls: string, title: string, run: () => void, ...children: Element[]) {
  const el = element("button", cls);
  el.setAttribute("type", "button");
  el.setAttribute("aria-label", title);
  el.title = title;
  el.append(...children);
  el.onclick = event => {
    event.preventDefault();
    event.stopPropagation();
    run();
  };
  return el;
}
function disclosure(el: Element, content: Element) {
  content.hidden = true;
  el.setAttribute("aria-expanded", "false");
  return () => {
    content.hidden = !content.hidden;
    el.setAttribute("aria-expanded", String(!content.hidden));
  };
}
function wrap(kind: string, child: Element) {
  const host = element("div");
  host.setAttribute("data-side-work-ui", kind);
  host.attachShadow({ mode: "open" }).append(element("style", "", branchStyle), child);
  return host;
}

export function installBranchUI(client: PluginClientContext) {
  const doc = browser.document;
  if (!doc?.body || !browser.MutationObserver) return;
  const serverId = client.paseo.agents.ref("_").address.serverId;
  const branches = new Map<string, Branch>();
  const pending = new Map<string, string[]>();
  const mounts = new Map<Element, Mount>();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let notice: Element | undefined;
  const style = element("style", "", pageStyle);
  doc.head.append(style);

  const t = (key: "parent" | "from" | "fork" | "unknown" | "recent" | "emptyContext" | "clipped" |
    "snapshot" | "missed" | "unavailable" | "remove" | "branchQuote" | "locate" | "branch" | "ask" | "work") => client.i18n.t(messages, `bar.${key}`);
  function toast(text: string) {
    clearTimeout(noticeTimer);
    notice?.remove();
    const label = element("div", "toast", text);
    label.setAttribute("role", "status");
    notice = wrap("notice", label);
    doc.body.append(notice);
    noticeTimer = setTimeout(() => notice?.remove(), 3500);
  }
  const locator = createLocator(() => toast(t("missed")));
  function open(branch: Branch, parent: boolean, origin?: SelectedExcerpt) {
    const { id, meta } = branch;
    const target = parent ? meta.parentAgentId : id;
    try {
      const layout = client.workspaceLayout(meta.workspaceId);
      const action = resolveParentTabAction(layout.get(), target, parent ? id : meta.parentAgentId);
      if (action.kind === "focus") layout.focus(action.tabId);
      else layout.open({ panelId: "paseo/agent", params: { agentId: target } }, {
        placement: parent && action.placement.type === "pane" ? action.placement : { type: "beside" },
      });
      if (parent) void locator.locate(target, origin).catch(() => toast(t("missed")));
      else locator.clear();
    } catch { toast(t("unavailable")); }
  }

  function header(branch: Branch) {
    const { meta } = branch;
    const stats = meta.contextStats;
    const forked = meta.forkStrategyUsed?.startsWith("native-");
    const title = meta.parentTitle || t("parent");
    const head = element("div", "head");
    const row = element("div", "row");
    const info = element("div", "more");
    const origins = meta.origins ?? (meta.selectedExcerpt ? [{ text: meta.selectedExcerpt }] : []);
    const from = button("from", t("from") + " " + title, () => open(branch, true, origins[0]),
      icon("branch"), element("span", "", t("from")), element("span", "clip", title), icon("open", 12));
    const status = forked ? t("fork") : !stats ? t("unknown") : stats.charCount ? t("recent") : t("emptyContext");
    const scope = button("scope", status, () => toggle(), element("span", "", status), icon("down", 13));
    if (forked || stats?.charCount) scope.prepend(element("span", "dot"));
    const toggle = disclosure(scope, info);
    if (stats) {
      info.append(element("div", "fact", client.i18n.t(messages, "bar.stats", {
        messages: stats.includedMessages, tools: stats.includedToolCalls, chars: stats.charCount,
      }) + (stats.truncated ? " · " + t("clipped") : "")));
    }
    if (forked || stats?.charCount) info.append(element("div", "", t("snapshot")));
    if (!stats && !forked) info.append(element("div", "", status));
    for (const o of origins) {
      info.append(button("", o.text, () => open(branch, true, o), icon("open", 13), element("span", "clip", o.text)));
    }
    row.append(from, scope);
    head.append(row, info);
    return head;
  }

  function quote(branch: Branch, origins: SelectedExcerpt[], remove?: Element) {
    const quote = element("div", remove ? "quote" : "quote sent");
    const lines = element("div", "lines");
    for (const [index, o] of origins.entries()) {
      const title = (o.sourceLabel || t("branchQuote")) + (origins.length > 1 ? " · " + (index + 1) : "");
      const caption = element("span", "caption");
      caption.append(element("span", "clip", title), icon("open", 11));
      lines.append(button("line", t("locate") + " · " + o.text, () => open(branch, true, o),
        caption, element("span", "excerpt", o.text)));
    }
    quote.append(lines);
    if (remove) quote.append(button("remove", t("remove") + " · " + t("branchQuote"),
      () => {
        remove.click();
        void client.composers({ agentId: branch.id })[0]?.focus().catch(() => {});
      }, icon("close", 15)));
    return quote;
  }

  function links(items: Branch[]) {
    const box = element("div");
    const list = element("div", "list");
    const label = items.length === 1 ? t("branch") : client.i18n.t(messages, "bar.branches", { count: items.length });
    const trigger = button("link", label, () => items.length === 1 ? open(items[0], false) : toggle(),
      icon("branch"), element("span", "", label), icon(items.length === 1 ? "open" : "down", 12));
    box.append(trigger);
    if (items.length === 1) return box;
    const toggle = disclosure(trigger, list);
    for (const b of items) {
      const text = t(b.meta.mode) + (b.meta.selectedExcerpt ? " · " + b.meta.selectedExcerpt : "");
      const date = new Date(b.meta.createdAt);
      const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      list.append(button("", text + " · " + date.toLocaleString(), () => { toggle(); open(b, false); },
        element("span", "clip", text), element("span", "time", time), icon("open", 12)));
    }
    box.append(list);
    return box;
  }

  // A stable native parent menu also covers older branches and messages
  // outside the virtualized list. Its count never changes just from scrolling.
  const menus = new Map<string, PluginButtonRegistration<PluginText>>();
  const dirty = new Set<string>();
  function updateMenu(parent: string) {
    const items = [...branches.values()].filter(b => b.meta.parentAgentId === parent)
      .sort((a, b) => b.meta.createdAt.localeCompare(a.meta.createdAt));
    const prev = menus.get(parent);
    if (!items.length) {
      prev?.remove();
      menus.delete(parent);
      return;
    }
    const label = messages.message("bar.allBranches", { count: items.length });
    const button = {
      label, title: label, icon: "GitBranch" as const,
      behavior: {
        kind: "menu" as const,
        items: items.map(b => ({
          kind: "item" as const, id: b.id, icon: b.meta.mode === "ask" ? "MessageCircleQuestion" as const : "PanelRight" as const,
          title: t(b.meta.mode) + " · " + (b.meta.selectedExcerpt || b.meta.parentTitle || t("parent"))
            .replace(/\s+/g, " ").slice(0, 42) + " · " + new Date(b.meta.createdAt).toLocaleString(),
          behavior: { kind: "action" as const, onPress: () => open(b, false) },
        })),
      },
    };
    if (prev) prev.update(button);
    else menus.set(parent, client.addComposerPill({
      id: "side-branches-" + parent, agentId: parent, workspaceId: items[0].meta.workspaceId, button,
    }));
  }

  // Some providers replay the question but drop plugin resource attachments.
  // Store only the IDs of messages observed with the real quote, never drafts.
  function remember(b: Branch, messageId: string) {
    const ids = pending.get(b.id) ?? b.meta.quotedMessageIds ?? [];
    if (ids.includes(messageId)) return;
    const updated = [...ids, messageId].slice(-20);
    pending.set(b.id, updated);
    void client.paseo.agents.ref(b.id).setMetadata({ [QUOTE_IDS_KEY]: updated }).catch(error => {
      console.warn("[side-work] Could not persist the quoted message ID", error);
    });
  }

  // Reconcile only mounted native views. React may recycle a history row,
  // unmount a composer, or keep an inactive tab in the same split.
  function sync() {
    timer = undefined;
    for (const parent of dirty) updateMenu(parent);
    dirty.clear();
    const route = parseHostRoute(browser.location);
    const active = new Set<Element>();
    function mount(at: Element, kind: string, id: string, place: "replace" | "before" | "prepend" | "append", render: () => Element) {
      active.add(at);
      const key = kind + id + client.i18n.locale;
      const prev = mounts.get(at);
      if (prev?.key === key && prev.host.isConnected) return;
      prev?.remove();
      const host = wrap(kind, render());
      if (place === "replace") at.setAttribute("data-side-work-original", "");
      if (place === "replace") at.before(host);
      else at[place](host);
      mounts.set(at, { host, key, remove() {
        if (place === "replace") at.removeAttribute("data-side-work-original");
        host.remove();
      } });
    }

    const chats = branches.size && !isForeignHostRoute(route, serverId) ? visibleChats() : [];
    for (const { agent, composer, scroll } of chats) {
      const branch = branches.get(agent);
      if (branch && (!route.workspaceId || branch.meta.workspaceId === route.workspaceId)) {
        if (composer) {
          let root = scroll;
          while (root.parentElement && !root.contains(composer)) root = root.parentElement;
          if (root !== doc.body && root.contains(composer) && root.closest(H.pane)) {
            mount(root, "source", agent, "prepend", () => header(branch));
          }
        }
        const origins = branch.meta.origins;
        if (branch.meta.structuredQuote && origins?.length) {
          const item = quoteItem(serverId, branch.meta.parentAgentId, agent, origins);
          // Never infer a quote from the first message or its text. Only dress
          // the actual native resource, preserving the native removal handler.
          const present = new Set<string>();
          const decorate = (control: Element, draft: boolean) => {
            if (control.textContent?.trim() !== item.title + item.identifier) return;
            const line = control.closest(H.attachmentLine);
            const pill = draft ? control.closest(H.quoteAttachment) : control.parentElement;
            if (!line || !pill) return;
            if (!draft) {
              const messageId = control.closest(H.historyRow)?.getAttribute(H.messageId);
              if (messageId) {
                present.add(messageId);
                remember(branch, messageId);
              }
            }
            const remove = draft ? all(pill, H.attachmentButtons)[1] : undefined;
            if (draft && !remove) return;
            const target = line.childElementCount === 1 && pill.parentElement?.parentElement === line ? line : pill;
            mount(target, draft ? "draft" : "sent", agent, "replace", () => quote(branch, origins, remove));
          };
          if (composer) {
            for (const pill of all(composer, H.quoteAttachment)) {
              const control = pill.querySelector(H.attachmentButtons);
              if (control) decorate(control, true);
            }
          }
          for (const line of all(scroll, H.attachmentLine)) {
            if (!line.closest(H.userMessage)) continue;
            for (const control of all(line, H.attachmentButtons)) decorate(control, false);
          }
          const quoted = pending.get(agent) ?? branch.meta.quotedMessageIds;
          if (quoted?.length) {
            for (const user of all(scroll, H.userMessage)) {
              const id = user.closest(H.historyRow)?.getAttribute(H.messageId);
              if (!id || present.has(id) || !quoted.includes(id)) continue;
              const bubble = user.querySelector(H.trailingRow)?.previousElementSibling;
              if (bubble) mount(bubble, "restored", id, "prepend", () => quote(branch, origins));
            }
          }
        }
      }

      const children = [...branches.values()].filter(b => b.meta.parentAgentId === agent &&
        (!route.workspaceId || b.meta.workspaceId === route.workspaceId))
        .sort((a, b) => b.meta.createdAt.localeCompare(a.meta.createdAt));
      if (!children.length) continue;
      const rows = new Map(all(scroll, H.historyRow).map(row => [row.getAttribute(H.messageId), row]));
      const groups = new Map<Element, Branch[]>();
      for (const b of children) {
        const anchors = new Set<Element>();
        for (const o of b.meta.origins ?? []) {
          const row = o.anchor?.messageId && rows.get(o.anchor.messageId);
          if (!row) continue;
          // A user message is a right-aligned horizontal flex container.
          // Put its button inside the bubble column before the hover actions.
          const target = row.querySelector(H.trailingRow) ?? row.querySelector(H.messageText);
          if (target) anchors.add(target);
        }
        for (const el of anchors) {
          if (!groups.has(el)) groups.set(el, []);
          groups.get(el)!.push(b);
        }
      }
      for (const [el, items] of groups) {
        const user = el.closest(H.trailingRow);
        mount(el, "links", items.map(b => b.id).join(","), user ? "before" : "append", () => links(items));
      }
    }
    for (const [at, m] of mounts) {
      if (active.has(at)) continue;
      m.remove();
      mounts.delete(at);
    }
  }
  function schedule() {
    if (!stopped && !timer) timer = setTimeout(sync, 50);
  }
  const observer = new browser.MutationObserver(schedule);
  observer.observe(doc.body, { subtree: true, childList: true, attributes: true, attributeFilter: H.activeAttributes });
  return {
    toast,
    track(id: string, meta: SideChatMetadata) {
      dirty.add(meta.parentAgentId);
      if (meta.quotedMessageIds) pending.delete(id);
      branches.set(id, { id, meta });
      schedule();
      return () => {
        branches.delete(id);
        dirty.add(meta.parentAgentId);
        schedule();
      };
    },
    dispose() {
      stopped = true;
      observer.disconnect();
      clearTimeout(timer);
      clearTimeout(noticeTimer);
      notice?.remove();
      locator.clear();
      for (const m of mounts.values()) m.remove();
      for (const menu of menus.values()) menu.remove();
      menus.clear();
      style.remove();
      mounts.clear();
      branches.clear();
    },
  };
}

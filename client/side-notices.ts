import type { PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import type { PluginText } from "@getpaseo/plugin";
import { sideNotices, type SideNotice } from "../shared/contracts";
import { sideWorkMessages } from "./i18n";

interface DisplayedNotice {
  pill: PluginButtonRegistration<PluginText>;
  timer: ReturnType<typeof setTimeout>;
  kind: SideNotice["kind"];
}

function noticeText(event: SideNotice) {
  if (event.kind === "completed") {
    const title = event.title.replace(/^\[(Side|Ask)\]\s*/i, "").trim();
    return title
      ? sideWorkMessages.message("notice.readyTitle", { title: title.slice(0, 25) })
      : sideWorkMessages.message("notice.ready");
  }
  const path = event.path.length > 30 ? "…" + event.path.slice(-29) : event.path;
  return event.count === 1
    ? sideWorkMessages.message("notice.overlap", { path })
    : sideWorkMessages.message("notice.overlaps", { path, total: event.count });
}

// The host scopes each pill to the parent composer. No focus change or draft edits on arrival.
export function installSideNotices(client: PluginClientContext) {
  const shown = new Map<string, DisplayedNotice>();
  let disposed = false;

  function dismiss(id: string) {
    const entry = shown.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.pill.remove();
    shown.delete(id);
  }

  const subscription = client.subscribe(sideNotices, {}, (event) => {
    if (disposed) return;
    const { sideAgentId, workspaceId, parentAgentId } = event;
    const previous = shown.get(sideAgentId);
    const conflict = event.kind === "conflict";
    if (previous?.kind === "conflict" && !conflict) return;

    const label = noticeText(event);
    const button = {
      title: label,
      label,
      icon: conflict ? "TriangleAlert" : "CircleCheck",
      behavior: {
        kind: "action" as const,
        onPress: () => {
          if (disposed) return;
          client.workspaceLayout(workspaceId).open(
            { panelId: "paseo/agent", params: { agentId: sideAgentId } },
            { placement: { type: "beside" } },
          );
          dismiss(sideAgentId);
        },
      },
    };

    if (previous) {
      clearTimeout(previous.timer);
      previous.pill.update(button);
    }
    const pill = previous?.pill ?? client.addComposerPill({
      id: `side-notice-${sideAgentId}`,
      workspaceId,
      agentId: parentAgentId,
      button,
    });
    const timer = setTimeout(() => dismiss(sideAgentId), conflict ? 30_000 : 12_000);
    shown.set(sideAgentId, { pill, timer, kind: event.kind });
  });
  void subscription.ready.catch((error) => {
    if (!disposed) console.warn("[side-work] notices unavailable", error);
  });

  return {
    dismiss,
    dispose() {
      disposed = true;
      subscription();
      for (const id of shown.keys()) dismiss(id);
    },
  };
}

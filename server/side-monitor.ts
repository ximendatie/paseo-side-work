import { isAbsolute, relative, resolve, sep } from "node:path";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import type { PluginHookAgent, PluginServerContext } from "@getpaseo/plugin/server";
import { parseSideChatMetadata, sideNotices, type SideNotice } from "../shared/contracts";
import type { SideWorkSettings } from "../shared/settings";

// Compare normalized paths, never file contents. Ignore writes outside this checkout.
export function writtenPath(cwd: string, item: AgentTimelineItem): string | null {
  if (item.type !== "tool_call" || item.status !== "completed") return null;
  const detail = item.detail;
  if (detail.type !== "write" && detail.type !== "edit") return null;
  if (!detail.filePath?.trim()) return null;
  const path = relative(cwd, resolve(cwd, detail.filePath));
  return !path || isAbsolute(path) || path === ".." || path.startsWith(".." + sep) ? null : path;
}

type Role = "parent" | "side";
type MonitorPaseo = Parameters<Parameters<PluginServerContext["addHook"]>[1]>[1]["paseo"];

function watchWrites(
  paseo: MonitorPaseo,
  side: PluginHookAgent,
  parentId: string,
  turnId: string | null,
  onConflict: (path: string, count: number) => void,
) {
  const writes = { parent: new Set<string>(), side: new Set<string>() };
  const warned = new Set<string>();
  const releases: Array<() => void> = [];
  let stopped = false;

  function stop() {
    stopped = true;
    for (const release of releases.splice(0)) release();
  }

  function record(role: Role, item: AgentTimelineItem) {
    const path = writtenPath(side.cwd, item);
    if (!path || stopped) return;
    writes[role].add(path);
    if (writes.parent.has(path) && writes.side.has(path) && !warned.has(path)) {
      warned.add(path);
      onConflict(path, warned.size);
    }
  }

  async function observe(role: Role, agentId: string) {
    const agent = paseo.agents.ref(agentId);
    let generation = 0;
    // Subscribe first, then fill the startup gap with the current turn only.
    // A fork can contain old tool calls copied from the parent.
    async function catchUp() {
      const revision = ++generation;
      const page = await agent.timeline.refetch({ direction: "tail", limit: 120 });
      if (stopped || generation !== revision || page.error) return;
      const currentTurn = role === "side" ? turnId : page.agent?.activeTurn?.turnId;
      if (!currentTurn) return;
      for (const entry of page.entries) {
        if (entry.turnId === currentTurn) record(role, entry.item);
      }
    }

    const sub = agent.timeline.subscribe(({ event }) => {
      if (stopped) return;
      if (event.type === "timeline") {
        if (role === "side" && event.turnId && turnId && event.turnId !== turnId) return;
        record(role, event.item);
      } else if (event.type === "replacement" || event.type === "rewind" || event.type === "subscription_restored") {
        if (event.type !== "subscription_restored") writes[role].clear();
        void catchUp().catch(() => {});
      } else if (event.type === "error") {
        stop();
      }
    });
    releases.push(sub);
    await sub.ready;
    if (!stopped) await catchUp().catch(() => {});
  }

  async function start() {
    const agent = (await paseo.agents.ref(parentId).refresh())?.agent;
    if (stopped || !agent || agent.archivedAt || agent.workspaceId !== side.workspaceId ||
        resolve(agent.cwd) !== resolve(side.cwd)) return;
    await Promise.all([observe("parent", parentId), observe("side", side.id)]);
  }

  void start().catch(stop);
  return stop;
}

export function installSideMonitor(server: PluginServerContext, settings: () => SideWorkSettings) {
  const listeners = new Set<(event: SideNotice) => void>();
  const active = new Map<string, { parentId: string; turnId: string | null; stop: () => void }>();

  server.handle(sideNotices, (_, ctx) => {
    const send = (event: SideNotice) => {
      void ctx.push(event).catch(() => listeners.delete(send));
    };
    listeners.add(send);
    ctx.signal.addEventListener("abort", () => listeners.delete(send), { once: true });
  });

  function emit(event: SideNotice) {
    for (const send of listeners) send(event);
  }

  function remove(id: string) {
    active.get(id)?.stop();
    active.delete(id);
  }

  function removeRelated(agent: PluginHookAgent) {
    remove(agent.id);
    for (const [id, side] of active) {
      if (side.parentId === agent.id) remove(id);
    }
  }

  const cleanups = [
    server.addHook("agent.turn.before", async ({ agent, turnId }, { paseo }) => {
      const meta = parseSideChatMetadata(agent.metadata);
      if (!meta || agent.background || meta.workspaceId !== agent.workspaceId ||
          meta.parentAgentId === agent.id || (agent.parentAgentId && agent.parentAgentId !== meta.parentAgentId)) return;
      if (turnId && active.get(agent.id)?.turnId === turnId) return;
      remove(agent.id);
      const target = {
        parentAgentId: meta.parentAgentId, workspaceId: meta.workspaceId, sideAgentId: agent.id,
      };
      const stop = meta.mode === "work" && settings().warnOnConflict
        ? watchWrites(paseo, agent, meta.parentAgentId, turnId, (path, count) => {
            if (settings().warnOnConflict) emit({ ...target, kind: "conflict", path, count });
          })
        : () => {};
      active.set(agent.id, { parentId: meta.parentAgentId, turnId, stop });
    }),
    server.addHook("agent.turn.after", async ({ agent, turnId, outcome }) => {
      const run = active.get(agent.id);
      if (!run || run.turnId !== turnId) return;
      remove(agent.id);
      if (outcome.kind === "completed" && settings().notifyOnCompletion && agent.workspaceId) {
        emit({
          kind: "completed", workspaceId: agent.workspaceId, parentAgentId: run.parentId,
          sideAgentId: agent.id, title: agent.title?.trim().slice(0, 80) ?? "",
        });
      }
    }),
    server.addHook("agent.archive.after", async ({ agent }) => removeRelated(agent)),
    server.addHook("agent.close.after", async ({ agent }) => removeRelated(agent)),
  ];

  return () => {
    for (const cleanup of cleanups) cleanup();
    for (const id of active.keys()) remove(id);
    listeners.clear();
  };
}

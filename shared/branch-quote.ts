import { defineRpc, PluginAttachmentSearchPayloadSchema, type PluginAttachmentItem } from "@getpaseo/plugin";
import { z } from "zod";
import type { SelectedExcerpt } from "./contracts";

export const QUOTE_SOURCE = "branch-quote";
export const searchBranchQuote = defineRpc({
  name: "side-work.find-quote",
  input: z.object({ query: z.string() }),
  output: PluginAttachmentSearchPayloadSchema,
});

export function quoteItem(serverId: string, parentId: string, sideId: string, origins: readonly SelectedExcerpt[]): PluginAttachmentItem {
  const text = origins.map(o => (o.sourceLabel ? o.sourceLabel + "\n" : "") + o.text).join("\n\n");
  const first = origins[0].text.replace(/\s+/g, " ").trim();
  const title = first.length > 52 ? first.slice(0, 51).replace(/[\uD800-\uDBFF]$/, "") + "…" : first;
  return {
    id: "side-" + sideId,
    resourceType: "side-work-quote",
    identifier: "❝",
    title: title + (origins.length > 1 ? "  +" + (origins.length - 1) : ""),
    text,
    url: `paseo://h/${encodeURIComponent(serverId)}/agent/${encodeURIComponent(parentId)}`,
  };
}

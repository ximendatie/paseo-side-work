import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { ForkStrategySchema, SideModeSchema, SidePlacementSchema } from "./contracts";

export const SideWorkSettingsSchema = z.object({
  defaultMode: SideModeSchema.default("work"),
  defaultPlacement: SidePlacementSchema.default("beside"),
  forkStrategy: ForkStrategySchema.default("auto"),
  maxContextChars: z.number().int().min(4000).max(80000).default(24000),
  maxTimelineEntries: z.number().int().min(20).max(300).default(120),
  includeToolCalls: z.boolean().default(true),
  warnOnConflict: z.boolean().default(true),
  notifyOnCompletion: z.boolean().default(true),
  autoArchiveOnPromote: z.boolean().default(false),
  registerBtwAlias: z.boolean().default(false),
});

export type SideWorkSettings = z.infer<typeof SideWorkSettingsSchema>;

export const DEFAULT_SIDE_WORK_SETTINGS: SideWorkSettings = {
  defaultMode: "work",
  defaultPlacement: "beside",
  forkStrategy: "auto",
  maxContextChars: 24000,
  maxTimelineEntries: 120,
  includeToolCalls: true,
  warnOnConflict: true,
  notifyOnCompletion: true,
  autoArchiveOnPromote: false,
  registerBtwAlias: false,
};

export const sideWorkSettingsDefinition = defineSettings({
  id: "side-work",
  scope: "host",
  version: 1,
  schema: SideWorkSettingsSchema,
});

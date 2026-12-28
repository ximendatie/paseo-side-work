// Desktop rejects dotted command-center IDs. RPC names follow different rules.
export const commandIds = {
  openWork: "side-work-open-work",
  openAsk: "side-work-open-ask",
  mergeBack: "side-work-merge-back",
  settings: "side-work-open-settings",
} as const;

// Leave /side and /btw to paseo-sidechat in the default configuration.
export const slashNames = {
  work: "side-work",
  ask: "side-ask",
  mergeBack: "merge-back",
} as const;

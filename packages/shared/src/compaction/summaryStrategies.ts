import { CLAUDE_DEFAULT_SUMMARY_PROMPT } from "./prompts/claudeDefault.ts";

/** How a "Fork and compact up to here" summary is written; provider-neutral data. */
export type SummaryStrategy =
  | { readonly id: "cursor-native"; readonly kind: "native" }
  | { readonly id: `prompt:${string}`; readonly kind: "prompt"; readonly prompt: string };

export type SummaryStrategyKind = SummaryStrategy["kind"];

export const DEFAULT_SUMMARY_STRATEGY_ID = "prompt:claude-default";

const DEFAULT_SUMMARY_STRATEGY = {
  id: DEFAULT_SUMMARY_STRATEGY_ID,
  kind: "prompt",
  prompt: CLAUDE_DEFAULT_SUMMARY_PROMPT,
} as const satisfies SummaryStrategy;

const SUMMARY_STRATEGIES: ReadonlyArray<SummaryStrategy> = [
  DEFAULT_SUMMARY_STRATEGY,
  // Cursor's own server-side summarizer; its prompt is Cursor's and not configurable.
  { id: "cursor-native", kind: "native" },
];

/** The requested strategy when known and runnable, else the default with `fellBack` set. */
export function resolveSummaryStrategy(
  id: string | undefined,
  supportedKinds: ReadonlyArray<SummaryStrategyKind>,
): { readonly strategy: SummaryStrategy; readonly fellBack: boolean } {
  const requested = SUMMARY_STRATEGIES.find((strategy) => strategy.id === id);
  if (requested !== undefined && supportedKinds.includes(requested.kind)) {
    return { strategy: requested, fellBack: false };
  }
  return { strategy: DEFAULT_SUMMARY_STRATEGY, fellBack: id !== undefined };
}

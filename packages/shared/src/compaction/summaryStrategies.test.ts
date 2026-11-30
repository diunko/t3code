import { describe, expect, it } from "vite-plus/test";

import { DEFAULT_SUMMARY_STRATEGY_ID, resolveSummaryStrategy } from "./summaryStrategies.ts";

describe("resolveSummaryStrategy", () => {
  it.each([
    { id: undefined, kinds: ["prompt"], expected: DEFAULT_SUMMARY_STRATEGY_ID, fellBack: false },
    {
      id: "cursor-native",
      kinds: ["prompt", "native"],
      expected: "cursor-native",
      fellBack: false,
    },
    {
      id: "prompt:unknown",
      kinds: ["prompt"],
      expected: DEFAULT_SUMMARY_STRATEGY_ID,
      fellBack: true,
    },
    {
      id: "cursor-native",
      kinds: ["prompt"],
      expected: DEFAULT_SUMMARY_STRATEGY_ID,
      fellBack: true,
    },
  ] as const)("$id with $kinds resolves to $expected", ({ id, kinds, expected, fellBack }) => {
    const resolved = resolveSummaryStrategy(id, kinds);
    expect(resolved.strategy.id).toBe(expected);
    expect(resolved.fellBack).toBe(fellBack);
  });
});

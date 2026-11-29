import { MessageId, ProviderDriverKind, RunAttemptId, RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveForkCompactionReasons } from "./forkCompaction.logic";

const prompt = (n: number, inputIntent = "turn_start") => ({
  item: {
    type: "user_message" as const,
    runId: RunId.make(`run-${n}`),
    messageId: MessageId.make(`message-${n}`),
    inputIntent,
  },
});
const item = (type: "compaction" | "handoff" | "assistant_message", n: number) => ({
  item: { type, runId: RunId.make(`run-${n}`) },
});
const run = (n: number, status: "completed" | "interrupted" = "completed") => ({
  id: RunId.make(`run-${n}`),
  status,
  activeAttemptId: RunAttemptId.make(`attempt-${n}`),
});
const turn = (n: number, nativeId: string | null = `uuid-${n}`) => ({
  runAttemptId: RunAttemptId.make(`attempt-${n}`),
  ordinal: n,
  nativeTurnRef:
    nativeId === null
      ? null
      : { driver: ProviderDriverKind.make("claudeAgent"), nativeId, strength: "strong" as const },
});

describe("deriveForkCompactionReasons", () => {
  it.each([
    {
      name: "offers a prompt after a completed turn with a cursor",
      items: [prompt(1), item("assistant_message", 1), prompt(2)],
      runs: [run(1), run(2)],
      turns: [turn(1)],
      busy: false,
      expected: null,
    },
    {
      name: "refuses while the thread is busy",
      items: [prompt(1), prompt(2)],
      runs: [run(1), run(2)],
      turns: [turn(1)],
      busy: true,
      expected: "Wait for the thread to finish.",
    },
    {
      name: "refuses before a compaction",
      items: [prompt(1), prompt(2), item("compaction", 2)],
      runs: [run(1), run(2)],
      turns: [turn(1)],
      busy: false,
      expected: "This message is from before a compaction.",
    },
    {
      name: "refuses before a provider switch",
      items: [prompt(1), prompt(2), item("handoff", 3), prompt(3)],
      runs: [run(1), run(2), run(3)],
      turns: [turn(1), turn(2)],
      busy: false,
      expected: "This message is from before a provider switch.",
    },
    {
      name: "refuses after an interrupted turn",
      items: [prompt(1), prompt(2)],
      runs: [run(1, "interrupted"), run(2)],
      turns: [turn(1)],
      busy: false,
      expected: "The turn before this message didn't complete.",
    },
    {
      name: "refuses after a turn with a synthetic cursor",
      items: [prompt(1), prompt(2)],
      runs: [run(1), run(2)],
      turns: [turn(1, "turn:1")],
      busy: false,
      expected: "Claude didn't record where the turn before this message ended.",
    },
    {
      name: "leaves an inherited turn to the server",
      items: [prompt(1), prompt(2)],
      runs: [run(2)],
      turns: [],
      busy: false,
      expected: null,
    },
  ])("$name", ({ items, runs, turns, busy, expected }) => {
    const reasons = deriveForkCompactionReasons({ items, runs, providerTurns: turns, busy });
    expect(reasons.get(MessageId.make("message-2"))).toBe(expected);
    expect(reasons.get(MessageId.make("message-1"))).toBe(
      "There's nothing before this message to summarize.",
    );
  });

  it("offers nothing on a steer", () => {
    const reasons = deriveForkCompactionReasons({
      items: [prompt(1), prompt(2, "steer")],
      runs: [run(1)],
      providerTurns: [turn(1)],
      busy: false,
    });
    expect(reasons.has(MessageId.make("message-2"))).toBe(false);
  });
});

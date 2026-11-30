import {
  latestProviderTurnForAttempt,
  type MessageId,
  type OrchestrationV2ForkCompaction,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { formatTokens } from "@t3tools/shared/usageFormat";

type TimelineItem = Pick<OrchestrationV2TurnItem, "type" | "runId"> & {
  readonly messageId?: MessageId;
  readonly inputIntent?: string;
};

/**
 * Whether "Fork and compact up to here" can be offered on each prompt, and if not, why. Only a
 * cheap check for the menu: inherited runs live in the parent, and the server checks again.
 * A null reason means the action is available.
 */
export function deriveForkCompactionReasons(input: {
  readonly items: ReadonlyArray<{ readonly item: TimelineItem }>;
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "status" | "activeAttemptId">>;
  readonly providerTurns: ReadonlyArray<
    Pick<
      OrchestrationV2ProviderTurn,
      "runAttemptId" | "ordinal" | "nativeTurnRef" | "providerThreadId"
    >
  >;
  readonly busy: boolean;
  /** Claude cuts after the turn before the message; Cursor at the message's own run. */
  readonly driver: string;
}): ReadonlyMap<MessageId, string | null> {
  const reasons = new Map<MessageId, string | null>();
  const runs = new Map(input.runs.map((run) => [run.id, run]));
  const lastIndexOf = (type: OrchestrationV2TurnItem["type"]) =>
    input.items.findLastIndex((row) => row.item.type === type);
  const lastCompaction = lastIndexOf("compaction");
  const lastHandoff = lastIndexOf("handoff");
  const firstPrompt = input.items.findIndex((row) => row.item.type === "user_message");
  let previousRunId: OrchestrationV2Run["id"] | null = null;
  input.items.forEach(({ item }, index) => {
    // Steers and promoted queued messages have no run of their own to cut before.
    if (
      item.type !== "user_message" ||
      item.messageId === undefined ||
      item.runId === null ||
      (item.inputIntent !== "turn_start" && item.inputIntent !== "queued_turn")
    ) {
      return;
    }
    const before = previousRunId === null ? undefined : runs.get(previousRunId);
    previousRunId = item.runId;
    const turnOf = (run: (typeof input.runs)[number] | undefined) =>
      run === undefined
        ? undefined
        : latestProviderTurnForAttempt(input.providerTurns, run.activeAttemptId);
    const beforeTurn = turnOf(before);
    const cursor = beforeTurn?.nativeTurnRef?.nativeId;
    // A Cursor run has a start checkpoint only after an earlier run of the same agent.
    const ownTurn = turnOf(runs.get(item.runId));
    const cursorCutMissing =
      before !== undefined &&
      (ownTurn?.nativeTurnRef == null || ownTurn.providerThreadId !== beforeTurn?.providerThreadId);
    reasons.set(
      item.messageId,
      index === firstPrompt
        ? "There's nothing before this message to summarize."
        : input.busy
          ? "Wait for the thread to finish."
          : lastCompaction > index
            ? "This message is from before a compaction."
            : lastHandoff > index
              ? "This message is from before a provider switch."
              : before !== undefined && before.status !== "completed"
                ? "The turn before this message didn't complete."
                : input.driver === "cursor"
                  ? cursorCutMissing
                    ? "Cursor has no saved state from just before this message."
                    : null
                  : before !== undefined && (cursor == null || cursor.startsWith("turn:"))
                    ? "Claude didn't record where the turn before this message ended."
                    : null,
    );
  });
  return reasons;
}

/** What the "Forked from conversation" divider says about the fork's summary. */
export type ForkDividerCompactionStatus =
  | { readonly kind: "running" }
  | { readonly kind: "completed"; readonly label: string; readonly tokens: string | null }
  | { readonly kind: "failed" };

export function forkDividerCompactionStatus(
  compaction: Pick<
    OrchestrationV2ForkCompaction,
    "status" | "cutMessageNumber" | "tokensBefore" | "tokensAfter"
  >,
): ForkDividerCompactionStatus {
  if (compaction.status === "running") return { kind: "running" };
  if (compaction.status === "failed") return { kind: "failed" };
  const { tokensBefore, tokensAfter } = compaction;
  return {
    kind: "completed",
    // Forks summarized before the server counted messages carry no number.
    label:
      compaction.cutMessageNumber === undefined
        ? "Summarized earlier messages"
        : `Summarized up to message ${compaction.cutMessageNumber}`,
    // Cursor reports no size before the summary.
    tokens:
      tokensAfter === undefined
        ? null
        : tokensBefore === undefined
          ? `${formatTokens(tokensAfter)} tokens`
          : `${formatTokens(tokensBefore)} → ${formatTokens(tokensAfter)} tokens`,
  };
}

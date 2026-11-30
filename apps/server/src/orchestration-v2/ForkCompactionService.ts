import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import {
  resolveSummaryStrategy,
  type SummaryStrategy,
} from "@t3tools/shared/compaction/summaryStrategies";
import {
  CommandId,
  isCompactionCommandMessage,
  latestProviderTurnForAttempt,
  type MessageId,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { isActiveRun } from "./CommandPolicy.ts";
import type { OrchestratorV2Error } from "./Orchestrator.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";
import { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";
import { RuntimePolicyV2 } from "./RuntimePolicy.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

/** A check the request failed; the message is shown on the fork's marker. */
export class ForkCompactionRefusedError extends Schema.TaggedError<ForkCompactionRefusedError>()(
  "ForkCompactionRefusedError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

const FAILED_MESSAGE = "The summary couldn't be made. Retry, or continue with the full history.";
const MAX_FORK_DEPTH = 64;
const isRefusal = Schema.is(ForkCompactionRefusedError);
const isAdapterRefusal = Schema.is(ProviderAdapter.ProviderAdapterCompactForkError);

function forkCompactionFailureMessage(cause: Cause.Cause<unknown>): string {
  const error = Option.getOrUndefined(Cause.findErrorOption(cause));
  return isRefusal(error) || isAdapterRefusal(error) ? error.message : FAILED_MESSAGE;
}

export class ForkCompactionService extends Context.Service<
  ForkCompactionService,
  {
    /** Builds the fork's compacted session and records the outcome; safe to run again. */
    readonly execute: (input: {
      readonly threadId: ThreadId;
      readonly requestId: CommandId;
    }) => Effect.Effect<
      void,
      OrchestratorV2Error | ThreadManagementService.ThreadManagementProviderInstanceDisabledError
    >;
  }
>()("t3/orchestration-v2/ForkCompactionService") {}

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStoreV2;
  const sessions = yield* ProviderSessionManagerV2;
  const runtimePolicy = yield* RuntimePolicyV2;
  const threads = yield* ThreadManagementService.ThreadManagementService;

  const refuse = (reason: string) => new ForkCompactionRefusedError({ reason });

  const loadLevel = (threadId: ThreadId) =>
    projections.getThreadRecords(
      threadId,
      ["runs", "providerThreads", "providerTurns", "attempts", "messages", "providerSessions"],
      { messageRoles: ["user"] },
    );

  /** Builds the adapter's input from the fork's history, refusing anything it can't pin exactly. */
  const prepare = Effect.fn("ForkCompactionService.prepare")(function* (input: {
    readonly sourceThreadId: ThreadId;
    readonly sourceRunId: RunId;
    readonly cutMessageId: MessageId;
    readonly requestId: CommandId;
  }) {
    // The conversation the fork carries: the source's runs, then each ancestor's up to its fork point.
    const levels: Array<{
      readonly records: Effect.Success<ReturnType<typeof loadLevel>>;
      readonly runs: ReadonlyArray<OrchestrationV2Run>;
    }> = [];
    let threadId = input.sourceThreadId;
    let throughRunId = input.sourceRunId;
    while (levels.length < MAX_FORK_DEPTH) {
      const records = yield* loadLevel(threadId);
      const through = records.runs.find((run) => run.id === throughRunId);
      if (through === undefined) return yield* refuse("The fork's source history is gone.");
      // The fork still holds runs rolled back after it was made; the filter below would drop them.
      if (through.status === "rolled_back") {
        return yield* refuse(
          "The thread this fork came from was rewound past the fork point, so its history can't be pinned exactly.",
        );
      }
      levels.push({
        records,
        runs: records.runs
          .filter((run) => run.status !== "rolled_back" && run.ordinal <= through.ordinal)
          .toSorted((left, right) => left.ordinal - right.ordinal),
      });
      const forkedFrom = records.thread.forkedFrom;
      if (forkedFrom?.type !== "run") break;
      threadId = forkedFrom.threadId;
      throughRunId = forkedFrom.runId;
    }
    const source = levels[0]!;
    if (source.records.runs.some(isActiveRun)) {
      return yield* refuse("Wait for the thread to finish before compacting it.");
    }
    const conversation = levels
      .toReversed()
      .flatMap((level) => level.runs.map((run) => ({ level, run })));
    const turnFor = ({ level, run }: (typeof conversation)[number]) =>
      run.activeAttemptId === null
        ? undefined
        : latestProviderTurnForAttempt(level.records.providerTurns, run.activeAttemptId);

    const cutIndex = conversation.findIndex(({ run }) => run.userMessageId === input.cutMessageId);
    if (cutIndex < 0) {
      return yield* refuse("Only a message that started a turn can be the cut.");
    }
    // Runs that never reached the provider are not in its conversation.
    const before = conversation
      .slice(0, cutIndex)
      .findLast((entry) => turnFor(entry) !== undefined);
    if (before === undefined) {
      return yield* refuse("There's nothing before this message to summarize.");
    }
    if (before.run.status !== "completed") {
      return yield* refuse(
        "The turn before this message didn't complete, so the cut would split it.",
      );
    }
    const cutTurn = turnFor(before)!;
    const keptTurn = turnFor(conversation[cutIndex]!);
    const sourceRun = source.runs.at(-1)!;
    const headTurn = turnFor({ level: source, run: sourceRun });
    const current = source.records.providerThreads.find(
      (providerThread) => providerThread.id === sourceRun.providerThreadId,
    );
    if (headTurn === undefined || current === undefined || current.providerSessionId === null) {
      return yield* refuse("The thread's latest turn has no provider history.");
    }

    const providerThreads = new Map(
      levels.flatMap((level) =>
        level.records.providerThreads.map((providerThread) => [providerThread.id, providerThread]),
      ),
    );
    const providerThreadChain: Array<OrchestrationV2ProviderThread> = [current];
    while (providerThreadChain.at(-1)!.id !== cutTurn.providerThreadId) {
      const parentId = providerThreadChain.at(-1)!.forkedFrom?.providerThreadId;
      const parent = parentId === undefined ? undefined : providerThreads.get(parentId);
      if (parent === undefined || providerThreadChain.length >= MAX_FORK_DEPTH) {
        return yield* refuse(
          "The agent got the history before this message as a handoff, not as its own conversation, so it can't be cut there.",
        );
      }
      providerThreadChain.push(parent);
    }

    const cutMessage = conversation[cutIndex]!.level.records.messages.find(
      (candidate) => candidate.id === input.cutMessageId,
    );
    if (cutMessage === undefined) return yield* refuse("The chosen message is gone.");
    const cutMessageNumber =
      1 +
      conversation
        .slice(0, cutIndex)
        .reduce(
          (count, { level, run }) =>
            count +
            level.records.messages.filter(
              (message) => message.runId === run.id && !isCompactionCommandMessage(message),
            ).length,
          0,
        );

    return {
      sourceThread: source.records.thread,
      sourceRun,
      providerSession: source.records.providerSessions.find(
        (session) => session.id === current.providerSessionId,
      ),
      providerSessionId: current.providerSessionId,
      cutMessageNumber,
      adapterInput: {
        requestId: input.requestId,
        providerThreadChain,
        cutTurn,
        ...(keptTurn === undefined ? {} : { keptTurn }),
        headTurn,
        // Turn start sends this projection, so the transcript holds it verbatim.
        cutMessageText: projectComposerContextForProvider({
          text: cutMessage.text,
          records: cutMessage.context?.records ?? [],
        }),
        appThread: source.records.thread,
        modelSelection: sourceRun.modelSelection,
      },
    };
  });

  const execute: ForkCompactionService["Service"]["execute"] = Effect.fn(
    "ForkCompactionService.execute",
  )(function* (input) {
    const target = yield* projections
      .getThreadRecords(input.threadId, ["contextTransfers"])
      .pipe(Effect.option);
    const transfer = Option.getOrUndefined(target)?.contextTransfers.find(
      (candidate) =>
        candidate.type === "fork" &&
        candidate.status === "pending" &&
        candidate.compaction?.status === "running" &&
        candidate.compaction.requestId === input.requestId,
    );
    const compaction = transfer?.compaction;
    const sourceRunId = transfer?.sourcePoint.runId;
    // Retried, discarded, or the fork was deleted.
    if (transfer === undefined || compaction === undefined) return;

    let strategyId: SummaryStrategy["id"] | undefined;
    let cutMessageNumber: number | undefined;
    const outcome = yield* Effect.gen(function* () {
      if (sourceRunId === undefined) return yield* refuse("The fork has no source turn.");
      const prepared = yield* prepare({
        sourceThreadId: transfer.sourceThreadId,
        sourceRunId,
        cutMessageId: compaction.cutMessageId,
        requestId: input.requestId,
      });
      const policy = yield* runtimePolicy.resolve({
        thread: prepared.sourceThread,
        modelSelection: prepared.adapterInput.modelSelection,
      });
      const current = prepared.adapterInput.providerThreadChain[0]!;
      const session = yield* sessions.open({
        threadId: prepared.sourceThread.id,
        providerSessionId: prepared.providerSessionId,
        modelSelection: prepared.adapterInput.modelSelection,
        runtimePolicy: policy,
        ...(prepared.providerSession === undefined
          ? {}
          : { resumeFromSession: prepared.providerSession }),
        ...(current.nativeThreadRef?.nativeId == null
          ? {}
          : { initialNativeThreadId: current.nativeThreadRef.nativeId }),
      });
      if (session.compactFork === undefined) {
        return yield* refuse("This provider can't compact a fork.");
      }
      // No choice is exposed yet; the code-level default always applies.
      const requestedStrategyId: string | undefined = undefined;
      const { strategy, fellBack } = resolveSummaryStrategy(
        requestedStrategyId,
        session.compactForkSummaryKinds ?? [],
      );
      if (fellBack) {
        yield* Effect.logWarning("Fork compaction fell back to the default summary strategy", {
          threadId: input.threadId,
          requested: requestedStrategyId,
          strategyId: strategy.id,
        });
      }
      strategyId = strategy.id;
      cutMessageNumber = prepared.cutMessageNumber;
      return yield* session.compactFork({
        ...prepared.adapterInput,
        summaryStrategy: strategy,
        runtimePolicy: policy,
      });
    }).pipe(Effect.exit);

    if (outcome._tag === "Failure") {
      if (Cause.hasInterruptsOnly(outcome.cause)) return yield* Effect.interrupt;
      yield* Effect.logWarning("Fork compaction failed", {
        threadId: input.threadId,
        requestId: input.requestId,
        cause: outcome.cause,
      });
      yield* threads.dispatch({
        type: "thread.fork-compaction.fail",
        commandId: CommandId.make(`${input.requestId}:fork-compaction-failed`),
        threadId: input.threadId,
        requestId: input.requestId,
        message: forkCompactionFailureMessage(outcome.cause),
        ...(strategyId === undefined ? {} : { strategyId }),
      });
      return;
    }
    yield* threads.dispatch({
      type: "thread.fork-compaction.complete",
      commandId: CommandId.make(`${input.requestId}:fork-compaction-complete`),
      threadId: input.threadId,
      requestId: input.requestId,
      nativeSessionId: outcome.value.nativeThreadId,
      headMessageId: outcome.value.headMessageId,
      summary: outcome.value.summary,
      ...(strategyId === undefined ? {} : { strategyId }),
      ...(cutMessageNumber === undefined ? {} : { cutMessageNumber }),
      ...(outcome.value.tokensAfter === undefined
        ? {}
        : { tokensAfter: outcome.value.tokensAfter }),
    });
  });

  return ForkCompactionService.of({ execute });
});

export const layer = Layer.effect(ForkCompactionService, make);

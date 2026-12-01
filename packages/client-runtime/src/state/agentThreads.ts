import {
  isListedThreadLineage,
  isLiveSubagentShell,
  ORCHESTRATION_V2_WS_METHODS,
  type EnvironmentId,
  type OrchestrationV2AgentThreads,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { request } from "../rpc/client.ts";
import { createEnvironmentQueryAtomFamily, selectEnvironmentQueryData } from "./runtime.ts";
import type { EnvironmentShellState } from "./shell.ts";

/** Settled agents shown under each parent before "N more". */
export const SETTLED_AGENTS_PER_PARENT = 3;
// A burst of changes (a family of agents finishing) costs one read.
const REREAD_DELAY = "500 millis";

interface AgentThreadMarks {
  /** Per thread, what a settled read depends on. */
  readonly marks: ReadonlyMap<ThreadId, string>;
  readonly newestCreatedMs: number;
}

const NO_MARKS: AgentThreadMarks = { marks: new Map(), newestCreatedMs: 0 };

function agentThreadMarks(
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  // Never falls, so the newest thread coming back from the archive does not pass for a new one.
  newestCreatedMs = 0,
): AgentThreadMarks {
  const marks = new Map<ThreadId, string>();
  for (const thread of threads) {
    const isAgent = thread.lineage.relationshipToParent === "subagent";
    const live = isAgent && isLiveSubagentShell(thread);
    const settlement = `${thread.settledOverride ?? ""}${thread.settledBranch ? ":branch" : ""}`;
    marks.set(thread.id, `${settlement}:${thread.treeParent ?? ""}${live ? ":live" : ""}`);
    newestCreatedMs = Math.max(newestCreatedMs, DateTime.toEpochMillis(thread.createdAt));
  }
  return { marks, newestCreatedMs };
}

/**
 * Which reads a shell change makes stale. Rows held here stay current, so an open read is stale only
 * when agents no shell sent may have opened (a thread settled, un-settled, moved, or an old one came),
 * or a new thread's parent is not held. A settled read also counts each parent's agents, so it is
 * stale when one stops, starts, or leaves.
 */
export function staleAgentThreadReads(
  previous: AgentThreadMarks,
  next: ReadonlyArray<OrchestrationV2ThreadShell>,
): { readonly marks: AgentThreadMarks; readonly open: boolean; readonly settled: boolean } {
  const marks = agentThreadMarks(next, previous.newestCreatedMs);
  let open = false;
  let settled = false;
  let shared = 0;
  for (const thread of next) {
    const mark = marks.marks.get(thread.id);
    const prior = previous.marks.get(thread.id);
    if (prior === undefined) {
      // A thread created since has no agents that a read could have missed.
      open ||= DateTime.toEpochMillis(thread.createdAt) <= previous.newestCreatedMs;
      const { parentThreadId } = thread.lineage;
      open ||=
        thread.lineage.relationshipToParent !== "subagent" &&
        parentThreadId !== null &&
        !marks.marks.has(parentThreadId);
      settled ||= !isListedThreadLineage(thread.lineage) && !isLiveSubagentShell(thread);
      continue;
    }
    shared += 1;
    if (prior === mark) continue;
    settled = true;
    open ||= prior.replace(":live", "") !== mark?.replace(":live", "");
  }
  if (shared !== previous.marks.size) settled = true;
  return { marks, open, settled: settled || open };
}

// Shared by every environment, so a rebuilt atom never reuses a revision another read answered.
let lastRevision = 0;

type AgentThreadReads = ReadonlyArray<OrchestrationV2AgentThreads>;
const NO_READS: AgentThreadReads = [];

/**
 * The finished agents that shells leave out, for the threads tree: every open one, and the newest
 * settled ones under each parent. Read once per shell generation and again when a change makes the
 * read stale. Mount the rows with `createThreadFamilyAtoms(...).mountUnlistedRows`.
 */
export function createAgentThreadAtoms<R, ER, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
  shellStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentShellState, E>>,
) {
  const readAtom = createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:orchestration:agent-threads",
    staleTimeMs: Number.POSITIVE_INFINITY,
    // A newer revision unmounts this read; with no idle time its wait is interrupted before the RPC.
    idleTtlMs: 0,
    execute: Effect.fn("AgentThreads.read")(function* (input: {
      readonly revision: number;
      readonly isReread: boolean;
      /** Null reads the open agents. */
      readonly settledUnder: ReadonlyArray<ThreadId> | null;
    }) {
      if (input.isReread) yield* Effect.sleep(REREAD_DELAY);
      return yield* request(
        ORCHESTRATION_V2_WS_METHODS.getAgentThreads,
        input.settledUnder === null
          ? {}
          : {
              settled: {
                threadIds: input.settledUnder,
                perParent: SETTLED_AGENTS_PER_PARENT,
              },
            },
      );
    }),
  });

  interface Revision {
    readonly revision: number;
    readonly isReread: boolean;
  }
  interface Revisions {
    readonly open: Revision;
    readonly settled: Revision;
  }
  // Null until this session's first snapshot: a cached shell reads nothing.
  const revisionsAtom = Atom.family((environmentId: EnvironmentId) => {
    let generation = 0;
    let threads: ReadonlyArray<OrchestrationV2ThreadShell> | null = null;
    let removedAt: EnvironmentShellState["removedAt"] | null = null;
    let marks = NO_MARKS;
    let revisions: Revisions | null = null;
    return Atom.make((get): Revisions | null => {
      const state = AsyncResult.getOrElse(get(shellStateAtom(environmentId)), () => null);
      const snapshot = state === null ? null : Option.getOrNull(state.snapshot);
      if (state === null || snapshot === null || state.generation === 0) return null;
      if (state.generation !== generation) {
        generation = state.generation;
        threads = snapshot.threads;
        removedAt = state.removedAt;
        marks = agentThreadMarks(threads, marks.newestCreatedMs);
        lastRevision += 1;
        const first = { revision: lastRevision, isReread: false };
        revisions = { open: first, settled: first };
      } else if (
        revisions !== null &&
        (threads !== snapshot.threads || removedAt !== state.removedAt)
      ) {
        // What left may be no row here: an agent a settled read counts, or the top of a settled
        // branch that now lets its agents go.
        const removed = removedAt !== state.removedAt;
        threads = snapshot.threads;
        removedAt = state.removedAt;
        const stale = staleAgentThreadReads(marks, threads);
        marks = stale.marks;
        if (stale.settled || removed) {
          lastRevision += 1;
          const reread = { revision: lastRevision, isReread: true };
          revisions = { open: stale.open || removed ? reread : revisions.open, settled: reread };
        }
      }
      return revisions;
    }).pipe(Atom.withLabel(`environment-agent-thread-revisions:${environmentId}`));
  });

  // The last answer per environment and kind. It stays while a newer read, or one under other
  // threads, is on its way, so rows do not blink out.
  const lastReads = new Map<string, AgentThreadReads>();
  const readsAtom = Atom.family((key: string) => {
    const [environmentId, settledUnder] = JSON.parse(key) as [
      EnvironmentId,
      ReadonlyArray<ThreadId> | null,
    ];
    const lastKey = `${environmentId}:${settledUnder === null ? "open" : "settled"}`;
    return Atom.make((get): AgentThreadReads => {
      const revisions = get(revisionsAtom(environmentId));
      if (revisions === null) {
        lastReads.delete(lastKey);
        return NO_READS;
      }
      const result = get(
        readAtom({
          environmentId,
          input: {
            ...(settledUnder === null ? revisions.open : revisions.settled),
            settledUnder,
          },
        }),
      );
      const read = selectEnvironmentQueryData(result);
      const last = lastReads.get(lastKey) ?? NO_READS;
      if (read === null || last[0] === read) return last;
      const next = [read];
      lastReads.set(lastKey, next);
      return next;
    }).pipe(Atom.withLabel(`environment-agent-threads:${key}`));
  });

  const readsKey = (environmentId: EnvironmentId, settledUnder: ReadonlyArray<ThreadId> | null) =>
    JSON.stringify([environmentId, settledUnder === null ? null : [...settledUnder].sort()]);

  const settledCountsAtom = Atom.family((key: string) => {
    const entries = JSON.parse(key) as ReadonlyArray<readonly [EnvironmentId, string]>;
    return Atom.make((get) => {
      const counts = new Map<EnvironmentId, ReadonlyMap<ThreadId, number>>();
      for (const [environmentId, reads] of entries) {
        counts.set(
          environmentId,
          new Map(
            (get(readsAtom(reads))[0]?.settledCounts ?? []).map(
              ({ parentThreadId, count }) => [parentThreadId, count] as const,
            ),
          ),
        );
      }
      return counts;
    }).pipe(Atom.withLabel(`environment-settled-agent-counts:${key}`));
  });

  return {
    /** The read of an environment's open agents, or of the settled ones under these threads. */
    readsAtom: (environmentId: EnvironmentId, settledUnder: ReadonlyArray<ThreadId> | null) =>
      readsAtom(readsKey(environmentId, settledUnder)),
    readsKey,
    /** Per environment and parent, how many settled agents the server has. */
    settledCountsAtom: (
      scopes: ReadonlyArray<{
        readonly environmentId: EnvironmentId;
        readonly settledUnder: ReadonlyArray<ThreadId>;
      }>,
    ) =>
      settledCountsAtom(
        JSON.stringify(
          scopes.map(
            ({ environmentId, settledUnder }) =>
              [environmentId, readsKey(environmentId, settledUnder)] as const,
          ),
        ),
      ),
  };
}

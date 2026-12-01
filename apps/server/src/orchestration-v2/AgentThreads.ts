import type {
  OrchestrationV2AgentThreads,
  OrchestrationV2GetAgentThreadsInput,
  OrchestrationV2ThreadShellSnapshot,
  ThreadId,
} from "@t3tools/contracts";
import {
  isListedThreadLineage,
  isLiveSubagentShell,
  isSettledSubagentShell,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  resolveThreadBranch,
  resolveThreadTreeParent,
  threadResultAtMs,
} from "@t3tools/shared/threadTree";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { ActiveShellIndexEntry } from "./ProjectionStore.ts";

type IndexEntry = Pick<
  ActiveShellIndexEntry,
  | "id"
  | "lineage"
  | "creationSource"
  | "settledOverride"
  | "settledBranch"
  | "treeParent"
  | "createdAt"
  | "settledAt"
  | "unsettledAt"
  | "lastSnoozeWakeAt"
  | "failed"
  | "latestRunCompletedAt"
  | "mayBeLive"
>;

/** Agents one read sends at most; the most recently updated open ones win. */
export const MAX_AGENT_THREADS = 300;

interface AgentThreadSelection {
  /** Agents to send once their shells prove not live. */
  readonly agentIds: ReadonlyArray<ThreadId>;
  /** The ancestors that a trimmed shell may lack, of these and of the listed threads read for. */
  readonly ancestorIds: ReadonlyArray<ThreadId>;
  /** Per parent, its settled agents that cannot be live. */
  readonly settledCounts: ReadonlyMap<ThreadId, number>;
}

const isSubagent = (entry: IndexEntry) => entry.lineage.relationshipToParent === "subagent";

/** What runs or asks is in every shell, so its place needs no read. */
export const indexedResultAtMs = (
  entry: Pick<IndexEntry, "lineage" | "failed" | "latestRunCompletedAt">,
) =>
  threadResultAtMs({
    isAgent: entry.lineage.relationshipToParent === "subagent",
    failed: entry.failed,
    completedAt: entry.latestRunCompletedAt,
  });

function indexAgents(index: ReadonlyArray<IndexEntry>) {
  const byId = new Map(index.map((entry) => [entry.id, entry] as const));
  const find = (threadId: ThreadId) => byId.get(threadId);
  const parentOf = (entry: IndexEntry) => resolveThreadTreeParent(entry, find);
  /** The settled thread that takes this one along. */
  const settledTopOf = (entry: IndexEntry) =>
    resolveThreadBranch(entry, {
      parentOf,
      isSnoozed: () => false,
      newsAtMs: indexedResultAtMs,
    })?.top ?? null;
  return {
    /** A finished agent with nothing left to hang on has no row. */
    hasPlace: (entry: IndexEntry) => parentOf(entry) !== null,
    settledTopOf,
    isSettledAgent: (agent: IndexEntry) =>
      isSettledSubagentShell(agent, {
        inSettledBranch: settledTopOf(agent) !== null,
        failed: agent.failed,
      }),
    /** Where each came from and where it was moved: a gone ancestor can hide one from the other. */
    ancestorIdsOf: (entries: ReadonlyArray<IndexEntry>, sentIds: ReadonlySet<ThreadId>) => {
      const ancestorIds = new Set<ThreadId>();
      const pending = [...entries];
      for (const entry of pending) {
        for (const parent of [resolveThreadTreeParent(entry, find, null), parentOf(entry)]) {
          if (parent === null || ancestorIds.has(parent.id) || sentIds.has(parent.id)) continue;
          // A listed thread that is not settled is in every shell, and has its ancestors read too.
          if (isListedThreadLineage(parent.lineage) && parent.settledOverride !== "settled") {
            continue;
          }
          ancestorIds.add(parent.id);
          pending.push(parent);
        }
      }
      return [...ancestorIds];
    },
  };
}

/** `index` is in update order, oldest first, as the store lists it. */
export function selectOpenAgentThreads(index: ReadonlyArray<IndexEntry>): AgentThreadSelection {
  const { ancestorIdsOf, hasPlace, isSettledAgent } = indexAgents(index);
  const agents = index
    .filter((entry) => isSubagent(entry) && hasPlace(entry) && !isSettledAgent(entry))
    .slice(-MAX_AGENT_THREADS);
  const agentIds = new Set(agents.map((entry) => entry.id));
  const unsettled = index.filter((entry) =>
    isSubagent(entry) ? entry.mayBeLive : entry.settledOverride !== "settled",
  );
  return {
    agentIds: [...agentIds],
    ancestorIds: ancestorIdsOf([...agents, ...unsettled], agentIds),
    settledCounts: new Map(),
  };
}

/**
 * Walks down from every unsettled thread and the named ones, most recently updated first, through
 * the agents it takes, so the agents of one that is not sent are not sent either. A thread in a
 * settled branch counts as that branch's top.
 */
export function selectSettledAgentThreads(
  index: ReadonlyArray<IndexEntry>,
  query: { readonly threadIds: ReadonlyArray<ThreadId>; readonly perParent: number },
): AgentThreadSelection {
  const { ancestorIdsOf, isSettledAgent, settledTopOf } = indexAgents(index);
  const named = new Set(query.threadIds);
  const childrenOf = new Map<ThreadId, IndexEntry[]>();
  const parents: IndexEntry[] = [];
  for (const entry of index) {
    const parentId = entry.lineage.parentThreadId;
    if (isListedThreadLineage(entry.lineage)) {
      const top = entry.settledOverride === "settled" ? entry : settledTopOf(entry);
      if (top === null || named.has(top.id) || !isListedThreadLineage(top.lineage)) {
        parents.push(entry);
      }
    } else if (parentId !== null) {
      const siblings = childrenOf.get(parentId);
      if (siblings) siblings.push(entry);
      else childrenOf.set(parentId, [entry]);
    }
  }
  parents.reverse();
  const agentIds: ThreadId[] = [];
  const settledCounts = new Map<ThreadId, number>();
  const seen = new Set<ThreadId>();
  for (const parent of parents) {
    if (seen.has(parent.id)) continue;
    seen.add(parent.id);
    const settled: IndexEntry[] = [];
    for (const child of childrenOf.get(parent.id) ?? []) {
      if (isSubagent(child) && isSettledAgent(child)) settled.push(child);
      else parents.push(child);
    }
    const idle = settled.filter((child) => !child.mayBeLive);
    if (idle.length > 0) settledCounts.set(parent.id, idle.length);
    const taken = [
      ...idle.slice(-query.perParent),
      ...settled.filter((child) => child.mayBeLive),
    ].slice(0, MAX_AGENT_THREADS - agentIds.length);
    for (const child of taken) agentIds.push(child.id);
    parents.push(...taken);
  }
  const sentIds = new Set(agentIds);
  return {
    agentIds,
    ancestorIds: ancestorIdsOf(
      index.filter((entry) => named.has(entry.id)),
      sentIds,
    ),
    settledCounts,
  };
}

/** Finished agents for a client's thread tree, read and decoded like `loadShellSnapshotParts`. */
export const loadAgentThreads = Effect.fn("AgentThreads.load")(function* <E1, E2, E3, E4>(input: {
  readonly sql: SqlClient.SqlClient;
  readonly listShellIndex: Effect.Effect<ReadonlyArray<ActiveShellIndexEntry>, E1>;
  readonly readThreads: (
    threadIds: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<Effect.Effect<OrchestrationV2ThreadShellSnapshot, E3>, E2>;
  readonly latestSequence: Effect.Effect<number, E4>;
  readonly query: OrchestrationV2GetAgentThreadsInput;
}) {
  const { settled } = input.query;
  const read = yield* input.sql
    .withTransaction(
      Effect.gen(function* () {
        const index = yield* input.listShellIndex;
        const selection =
          settled === undefined
            ? selectOpenAgentThreads(index)
            : selectSettledAgentThreads(index, settled);
        const threadIds = [...selection.agentIds, ...selection.ancestorIds];
        return {
          selection,
          mayBeLiveIds: new Set(index.filter((entry) => entry.mayBeLive).map((entry) => entry.id)),
          decodeThreads: threadIds.length === 0 ? null : yield* input.readThreads(threadIds),
          snapshotSequence: yield* input.latestSequence,
        };
      }),
    )
    .pipe(NodeSqliteClient.readOnly);
  const shells = read.decodeThreads === null ? [] : (yield* read.decodeThreads).threads;
  // Every shell already has the live ones.
  const threads = shells.filter(
    (thread) => thread.lineage.relationshipToParent !== "subagent" || !isLiveSubagentShell(thread),
  );
  const settledCounts = new Map(read.selection.settledCounts);
  if (settled !== undefined) {
    for (const { id, lineage } of threads) {
      if (!read.mayBeLiveIds.has(id) || lineage.parentThreadId === null) continue;
      settledCounts.set(
        lineage.parentThreadId,
        (settledCounts.get(lineage.parentThreadId) ?? 0) + 1,
      );
    }
  }
  return {
    snapshotSequence: read.snapshotSequence,
    threads,
    settledCounts: Array.from(settledCounts, ([parentThreadId, count]) => ({
      parentThreadId,
      count,
    })),
  } satisfies OrchestrationV2AgentThreads;
});

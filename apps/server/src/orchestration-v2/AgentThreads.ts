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
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { ActiveShellIndexEntry } from "./ProjectionStore.ts";

type IndexEntry = Pick<
  ActiveShellIndexEntry,
  "id" | "lineage" | "creationSource" | "settledOverride" | "mayBeLive"
>;

/** Agents one read sends at most; the most recently updated open ones win. */
export const MAX_AGENT_THREADS = 300;

interface AgentThreadSelection {
  /** Agents to send once their shells prove not live. */
  readonly agentIds: ReadonlyArray<ThreadId>;
  /** Their ancestors that a trimmed shell may lack. */
  readonly ancestorIds: ReadonlyArray<ThreadId>;
  /** Per parent, its settled agents that cannot be live. */
  readonly settledCounts: ReadonlyMap<ThreadId, number>;
}

const isSubagent = (entry: IndexEntry) => entry.lineage.relationshipToParent === "subagent";

function indexAgents(index: ReadonlyArray<IndexEntry>) {
  const byId = new Map(index.map((entry) => [entry.id, entry] as const));
  const parentOf = (entry: IndexEntry) =>
    isListedThreadLineage(entry.lineage) || entry.lineage.parentThreadId === null
      ? undefined
      : byId.get(entry.lineage.parentThreadId);
  const isSettled = (thread: IndexEntry) => {
    const seen = new Set<ThreadId>();
    for (
      let current: IndexEntry | undefined = thread;
      current !== undefined && !seen.has(current.id);
      current = parentOf(current)
    ) {
      if (current.settledOverride !== null) return current.settledOverride === "settled";
      seen.add(current.id);
    }
    return false;
  };
  return {
    parentOf,
    /** Clients hang an agent whose parent is gone on its root; without one it has no row. */
    hasPlace: (entry: IndexEntry) =>
      parentOf(entry) !== undefined || byId.has(entry.lineage.rootThreadId),
    isSettledAgent: (agent: IndexEntry) => {
      const parent = parentOf(agent);
      return isSettledSubagentShell(agent, parent !== undefined && isSettled(parent));
    },
  };
}

/** `index` is in update order, oldest first, as the store lists it. */
export function selectOpenAgentThreads(index: ReadonlyArray<IndexEntry>): AgentThreadSelection {
  const { parentOf, hasPlace, isSettledAgent } = indexAgents(index);
  const agents = index
    .filter((entry) => isSubagent(entry) && hasPlace(entry) && !isSettledAgent(entry))
    .slice(-MAX_AGENT_THREADS);
  const agentIds = new Set(agents.map((entry) => entry.id));
  const ancestorIds = new Set<ThreadId>();
  for (const agent of agents) {
    for (
      let parent = parentOf(agent);
      parent !== undefined && !ancestorIds.has(parent.id) && !agentIds.has(parent.id);
      parent = parentOf(parent)
    ) {
      // A listed thread that is not settled is in every shell.
      if (isListedThreadLineage(parent.lineage) && parent.settledOverride !== "settled") break;
      ancestorIds.add(parent.id);
    }
  }
  return { agentIds: [...agentIds], ancestorIds: [...ancestorIds], settledCounts: new Map() };
}

/**
 * Walks down from every unsettled thread and the named ones, most recently updated first, through
 * the agents it takes, so the agents of one that is not sent are not sent either.
 */
export function selectSettledAgentThreads(
  index: ReadonlyArray<IndexEntry>,
  query: { readonly threadIds: ReadonlyArray<ThreadId>; readonly perParent: number },
): AgentThreadSelection {
  const { isSettledAgent } = indexAgents(index);
  const named = new Set(query.threadIds);
  const childrenOf = new Map<ThreadId, IndexEntry[]>();
  const parents: IndexEntry[] = [];
  for (const entry of index) {
    const parentId = entry.lineage.parentThreadId;
    if (isListedThreadLineage(entry.lineage)) {
      if (entry.settledOverride !== "settled" || named.has(entry.id)) parents.push(entry);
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
  return { agentIds, ancestorIds: [], settledCounts };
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

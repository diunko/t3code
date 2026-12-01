import {
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
  type ThreadId,
  type ThreadTreeParent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

/** Clients hold times as ISO strings. */
type ThreadTime = DateTime.Utc | string | null | undefined;

/** What positions and branches need of a thread. */
export interface ThreadTreeNode extends Pick<
  OrchestrationV2ThreadShell,
  "id" | "lineage" | "settledOverride"
> {
  readonly treeParent?: ThreadTreeParent | null | undefined;
  readonly treeMovedAt?: ThreadTime;
  readonly settledBranch?: boolean | undefined;
  readonly snoozedBranch?: boolean | undefined;
  readonly createdAt: ThreadTime;
  readonly settledAt: ThreadTime;
  readonly unsettledAt?: ThreadTime;
  readonly snoozedAt?: ThreadTime;
  readonly lastSnoozeWakeAt?: ThreadTime;
  readonly snoozedUntil?: ThreadTime;
  readonly archivedAt?: unknown;
  readonly delegatedFrom?: unknown;
}

type FindThread<T> = (threadId: ThreadId) => T | undefined;

/** Whether a thread comes from another one; null where its lineage is not known far enough. */
function comesFrom(
  thread: ThreadTreeNode,
  ancestorId: ThreadId,
  find: FindThread<ThreadTreeNode>,
): boolean | null {
  const seen = new Set<ThreadId>([thread.id]);
  if (ancestorId === thread.lineage.rootThreadId) return !seen.has(ancestorId);
  let id = thread.lineage.parentThreadId;
  while (id !== null && !seen.has(id)) {
    if (id === ancestorId) return true;
    seen.add(id);
    const found = find(id);
    if (found === undefined) return null;
    id = found.lineage.parentThreadId;
  }
  return false;
}

/**
 * The thread one sits under in the threads tree; null at the top level. A gone lineage ancestor
 * leaves its place to its own nearest one, and one this side does not know to the lineage's root.
 * What hung under any other gone thread returns to its place by lineage.
 */
function resolveThreadTreeParent<T extends ThreadTreeNode>(
  thread: ThreadTreeNode,
  find: FindThread<T>,
  treeParent: ThreadTreeParent | null,
): T | null {
  if (treeParent === "top-level") return null;
  const seen = new Set<ThreadId>([thread.id]);
  let id = treeParent ?? thread.lineage.parentThreadId;
  if (treeParent !== null) {
    const found = find(treeParent);
    const isGone = found === undefined || found.archivedAt != null;
    if (isGone && comesFrom(thread, treeParent, find) !== true) id = thread.lineage.parentThreadId;
  }
  while (id !== null && !seen.has(id)) {
    seen.add(id);
    const found = find(id);
    if (found !== undefined && found.archivedAt == null) return found;
    id = found === undefined ? thread.lineage.rootThreadId : found.lineage.parentThreadId;
  }
  return null;
}

/** Links with every loop cut at one of its members, the same one wherever the loop is entered. */
export function withoutLoops<T>(
  linkOf: (item: T) => T | null,
  cutAt: (loop: ReadonlyArray<T>) => T,
): (item: T) => T | null {
  const links = new Map<T, T | null>();
  return (item) => {
    const path = new Set<T>();
    let at: T | null = item;
    while (at !== null && !links.has(at)) {
      path.add(at);
      const next = linkOf(at);
      links.set(at, next);
      at = next;
    }
    if (at !== null && path.has(at)) {
      const loop = [at];
      for (let next = links.get(at)!; next !== at; next = links.get(next)!) loop.push(next);
      links.set(cutAt(loop), null);
    }
    return links.get(item) ?? null;
  };
}

/** By creation, then by id. */
export function compareThreadAge(left: ThreadTreeNode, right: ThreadTreeNode): number {
  return (
    (toMs(left.createdAt) ?? 0) - (toMs(right.createdAt) ?? 0) ||
    (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  );
}

/** Agents and side chats stay under their parent. */
export function canMoveInThreadTree(
  thread: Pick<ThreadTreeNode, "lineage" | "delegatedFrom">,
): boolean {
  return isListedThreadLineage(thread.lineage) && thread.delegatedFrom == null;
}

/**
 * Every thread's place in the outline. Archived or unknown threads, or half of a promote, can leave
 * a loop; it opens at its oldest moved thread, which is then at the top level.
 */
export function makeThreadTree<T extends ThreadTreeNode>(
  /** A thread by its id, as `near` refers to it. */
  findNear: (near: T, threadId: ThreadId) => T | undefined,
  /** Where a thread hangs, whatever its lineage; undefined where its lineage decides. */
  parentElsewhere: (thread: T) => T | null | undefined = () => undefined,
) {
  const resolve = (thread: T, treeParent: ThreadTreeParent | null): T | null => {
    const elsewhere = parentElsewhere(thread);
    if (elsewhere !== undefined) return elsewhere;
    return resolveThreadTreeParent(thread, (id) => findNear(thread, id), treeParent);
  };
  const parentOf = withoutLoops<T>(
    (thread) => resolve(thread, thread.treeParent ?? null),
    (loop) => {
      const moved = loop.filter((thread) => thread.treeParent != null);
      return (moved.length > 0 ? moved : [...loop]).sort(compareThreadAge)[0]!;
    },
  );
  /** Where a thread hangs unless it is moved. */
  const originOf = (thread: T) => resolve(thread, null);
  const isUnder = (thread: T, top: T): boolean => {
    let above = parentOf(thread);
    while (above !== null && above !== top) above = parentOf(above);
    return above !== null;
  };
  const lineageHas = (thread: T, ancestorId: ThreadId) =>
    comesFrom(thread, ancestorId, (id) => findNear(thread, id));
  const isFrom = (thread: T, ancestorId: ThreadId) => lineageHas(thread, ancestorId) === true;
  /** The thread beside a moved one, that it hung under directly or further down. */
  const outdentedFrom = (thread: T): T | null => {
    const parent = parentOf(thread);
    let level = thread.treeParent == null ? null : originOf(thread);
    if (level === parent) return null;
    while (level !== null && parentOf(level) !== parent) level = parentOf(level);
    return level === thread ? null : level;
  };
  /** The stored position that puts a thread there. */
  const placeUnder = (thread: T, parent: T | null): ThreadTreeParent | null =>
    originOf(thread) === parent ? null : (parent?.id ?? "top-level");
  return {
    parentOf,
    originOf,
    isUnder,
    isFrom,
    outdentedFrom,
    placeUnder,
    /** Only a promote puts a thread under one that it does not come from, or that comes from it. */
    isPromotedOver: (thread: T): boolean => {
      const parent = thread.treeParent == null ? null : parentOf(thread);
      if (parent === null) return false;
      return (
        isFrom(parent, thread.id) ||
        // What was outdented onto such a level is told by the thread it came out of.
        (lineageHas(thread, parent.id) === false && outdentedFrom(thread) === null)
      );
    },
    makesLoop: (thread: T, treeParent: ThreadTreeParent | null): boolean => {
      const parent = resolve(thread, treeParent);
      return parent !== null && (parent === thread || isUnder(parent, thread));
    },
    /** A thread and its parent trading places; null where that is not offered. */
    promotionOf: (thread: T, nowMs: number) => {
      const parent = parentOf(thread);
      if (parent === null || !canMoveInThreadTree(thread) || !canMoveInThreadTree(parent)) {
        return null;
      }
      // What hangs under it would be put away with it.
      const isPutAway =
        thread.archivedAt != null ||
        thread.settledOverride === "settled" ||
        (toMs(thread.snoozedUntil) ?? -Infinity) > nowMs;
      if (isPutAway) return null;
      return {
        parent,
        treeParent: placeUnder(thread, parentOf(parent)),
        parentTreeParent: placeUnder(parent, thread),
      };
    },
  };
}

function toMs(time: ThreadTime): number | null {
  if (time == null) return null;
  const ms = typeof time === "string" ? Date.parse(time) : DateTime.toEpochMillis(time);
  return Number.isNaN(ms) ? null : ms;
}

/** When a thread last had a result. An agent's goes to its parent, unless it failed. */
export function threadResultAtMs(thread: {
  readonly isAgent: boolean;
  readonly failed: boolean;
  readonly completedAt: ThreadTime;
}): number {
  if (thread.failed) return toMs(thread.completedAt) ?? Infinity;
  return thread.isAgent ? -Infinity : (toMs(thread.completedAt) ?? -Infinity);
}

/** When the user last took it, and what hangs under it, out of a branch. */
function keptOutAtMs(thread: ThreadTreeNode): number {
  return Math.max(
    toMs(thread.unsettledAt) ?? (thread.settledOverride === "active" ? Infinity : -Infinity),
    toMs(thread.treeMovedAt) ?? -Infinity,
  );
}

/**
 * The nearest tree ancestor whose settle or snooze takes this thread along. It takes what is older:
 * a thread stays out once it has a result, is un-settled, moved, wakes or is created after.
 * Un-settling or moving one keeps its own branch out too. Where a time is missing, the thread stays out.
 */
export function resolveThreadBranch<T extends ThreadTreeNode>(
  thread: T,
  input: {
    readonly parentOf: (thread: T) => T | null;
    readonly isSnoozed: (thread: T) => boolean;
    /** Its last result or timed wake; Infinity while it runs or asks. */
    readonly newsAtMs: (thread: T) => number;
  },
): { readonly top: T; readonly state: "settled" | "snoozed" } | null {
  const seen = new Set<T>([thread]);
  let newestMs = Math.max(
    input.newsAtMs(thread),
    toMs(thread.createdAt) ?? Infinity,
    toMs(thread.lastSnoozeWakeAt) ?? -Infinity,
    keptOutAtMs(thread),
  );
  for (
    let top = input.parentOf(thread);
    top !== null && !seen.has(top);
    top = input.parentOf(top)
  ) {
    seen.add(top);
    const state =
      top.snoozedBranch === true && input.isSnoozed(top)
        ? "snoozed"
        : top.settledBranch === true && top.settledOverride === "settled"
          ? "settled"
          : null;
    const putAwayAt = state === "snoozed" ? top.snoozedAt : top.settledAt;
    if (state !== null && newestMs <= (toMs(putAwayAt) ?? -Infinity)) return { top, state };
    newestMs = Math.max(newestMs, keptOutAtMs(top));
  }
  return null;
}

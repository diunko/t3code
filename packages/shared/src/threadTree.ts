import type { OrchestrationV2ThreadShell, ThreadId, ThreadTreeParent } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

/** Clients hold times as ISO strings. */
type ThreadTime = DateTime.Utc | string | null | undefined;

/** What positions and branches need of a thread. */
export interface ThreadTreeNode extends Pick<
  OrchestrationV2ThreadShell,
  "id" | "lineage" | "settledOverride"
> {
  readonly treeParent?: ThreadTreeParent | null | undefined;
  readonly settledBranch?: boolean | undefined;
  readonly snoozedBranch?: boolean | undefined;
  readonly createdAt: ThreadTime;
  readonly settledAt: ThreadTime;
  readonly unsettledAt?: ThreadTime;
  readonly snoozedAt?: ThreadTime;
  readonly lastSnoozeWakeAt?: ThreadTime;
  readonly archivedAt?: unknown;
}

/**
 * The thread one sits under in the threads tree; null at the top level. A gone parent leaves its
 * place to its nearest lineage ancestor, and one this side does not know to the lineage's root.
 */
export function resolveThreadTreeParent<T extends ThreadTreeNode>(
  thread: ThreadTreeNode,
  find: (threadId: ThreadId) => T | undefined,
  treeParent: ThreadTreeParent | null = thread.treeParent ?? null,
): T | null {
  if (treeParent === "top-level") return null;
  const seen = new Set<ThreadId>([thread.id]);
  let id = treeParent ?? thread.lineage.parentThreadId;
  while (id !== null && !seen.has(id)) {
    seen.add(id);
    const found = find(id);
    if (found !== undefined && found.archivedAt == null) return found;
    id = found === undefined ? thread.lineage.rootThreadId : found.lineage.parentThreadId;
  }
  return null;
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

function unsettledAtMs(thread: ThreadTreeNode): number {
  return toMs(thread.unsettledAt) ?? (thread.settledOverride === "active" ? Infinity : -Infinity);
}

/**
 * The nearest tree ancestor whose settle or snooze takes this thread along. It takes what is older:
 * a thread stays out once it has a result, is un-settled, wakes or is created after. Un-settling one
 * keeps its own branch out too. Where a time is missing, the thread stays out.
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
    unsettledAtMs(thread),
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
    newestMs = Math.max(newestMs, unsettledAtMs(top));
  }
  return null;
}

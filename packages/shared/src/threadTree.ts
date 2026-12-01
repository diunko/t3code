import type { OrchestrationV2ThreadShell, ThreadId, ThreadTreeParent } from "@t3tools/contracts";

/** What positions and branches need of a thread. */
export interface ThreadTreeNode extends Pick<
  OrchestrationV2ThreadShell,
  "id" | "lineage" | "settledOverride"
> {
  readonly treeParent?: ThreadTreeParent | null | undefined;
  readonly settledBranch?: boolean | undefined;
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

/**
 * The nearest tree ancestor whose settle or snooze takes this thread along. The user keeping the
 * thread, or an ancestor below that one, open stops a settle, not a snooze.
 */
export function resolveThreadBranch<T extends ThreadTreeNode>(
  thread: T,
  parentOf: (thread: T) => T | null,
  isBranchSnoozed: (thread: T) => boolean,
): { readonly top: T; readonly state: "settled" | "snoozed" } | null {
  const seen = new Set<T>([thread]);
  let keptOpen = thread.settledOverride === "active";
  for (let top = parentOf(thread); top !== null && !seen.has(top); top = parentOf(top)) {
    seen.add(top);
    if (isBranchSnoozed(top)) return { top, state: "snoozed" };
    if (top.settledOverride === "active") keptOpen = true;
    else if (!keptOpen && top.settledOverride === "settled" && top.settledBranch === true) {
      return { top, state: "settled" };
    }
  }
  return null;
}

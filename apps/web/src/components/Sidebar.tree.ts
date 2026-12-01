import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import { isLiveSubagentShell, type EnvironmentId, type ThreadId } from "@t3tools/contracts";

import type { SidebarThreadSummary } from "../types";
import {
  firstValidTimestampMs,
  hasUnseenCompletion,
  resolveSidebarThreadStatus,
  resolveThreadLastVisitedAt,
  type SidebarThreadStatus,
} from "./Sidebar.logic";

export type SidebarTreeKind = "fork" | "subagent" | "side-chat";

export type SidebarTreeMark =
  | "question"
  | "approval"
  | "failed"
  | "fresh"
  | "woke"
  | "working"
  | "waiting"
  | "idle";

// Most urgent first. Waiting and idle threads both ask nothing of the user.
const MARK_URGENCY: Record<SidebarTreeMark, number> = {
  question: 0,
  approval: 0,
  failed: 1,
  fresh: 2,
  woke: 3,
  working: 4,
  waiting: 5,
  idle: 5,
};

const STATUS_MARK: Record<Exclude<SidebarThreadStatus, "ready">, SidebarTreeMark> = {
  input: "question",
  request: "question",
  approval: "approval",
  failed: "failed",
  summary_failed: "failed",
  limited: "failed",
  preparing: "working",
  working: "working",
  summarizing: "working",
  waiting: "waiting",
};

const MAX_DEPTH = 3;

export function resolveSidebarTreeMark(input: {
  readonly status: SidebarThreadStatus;
  readonly isWoke: boolean;
  readonly isUnread: boolean;
}): SidebarTreeMark {
  if (input.status !== "ready") return STATUS_MARK[input.status];
  return input.isWoke ? "woke" : input.isUnread ? "fresh" : "idle";
}

/** Whether a title reads at full strength: it needs an answer, or has a fresh result or a failure. */
export function isSidebarTreeMarkProminent(mark: SidebarTreeMark): boolean {
  return MARK_URGENCY[mark] <= MARK_URGENCY.fresh;
}

type TreeThread = SidebarThreadSummary;

function keyIn(environmentId: EnvironmentId, threadId: ThreadId): string {
  return scopedThreadKey(scopeThreadRef(environmentId, threadId));
}

function keyOf(thread: Pick<TreeThread, "environmentId" | "id">): string {
  return keyIn(thread.environmentId, thread.id);
}

/** A task a linked environment runs for a listed thread reads as that thread's subagent. */
export function sidebarTreeKind(
  thread: Pick<TreeThread, "environmentId" | "id" | "lineage">,
  delegatedUnderParent: ReadonlySet<string>,
): SidebarTreeKind | null {
  if (thread.lineage.sideChat === true) return "side-chat";
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  if (isShownUnderParent(ref, thread.lineage, delegatedUnderParent)) return "subagent";
  return thread.lineage.relationshipToParent === "fork" ? "fork" : null;
}

/** Subagents and side chats have no section of their own; they go where their parent is. */
export function followsSidebarTreeParent(kind: SidebarTreeKind | null): boolean {
  return kind === "subagent" || kind === "side-chat";
}

/** Shells can include idle subagents, such as the parents of other subagents. */
export function isSidebarTreeSubagentShown(thread: Pick<TreeThread, "source">): boolean {
  return isLiveSubagentShell(thread.source);
}

function parentKeyOf(thread: TreeThread, delegatedUnderParent: ReadonlySet<string>): string | null {
  if (thread.delegatedFrom != null && delegatedUnderParent.has(keyOf(thread))) {
    return keyIn(thread.delegatedFrom.environmentId, thread.delegatedFrom.threadId);
  }
  const { parentThreadId } = thread.lineage;
  return parentThreadId === null ? null : keyIn(thread.environmentId, parentThreadId);
}

/** The row standing for an open thread: its own, or that of its nearest ancestor with one. */
export function resolveSidebarTreeRowKey(input: {
  readonly threadKey: string;
  readonly threads: readonly TreeThread[];
  readonly rowKeys: ReadonlySet<string>;
  readonly delegatedUnderParent: ReadonlySet<string>;
}): string | null {
  const { threadKey, threads, rowKeys, delegatedUnderParent } = input;
  if (rowKeys.has(threadKey)) return threadKey;
  const threadByKey = new Map(threads.map((thread) => [keyOf(thread), thread] as const));
  const seen = new Set<string>();
  let key: string | null = threadKey;
  while (key !== null && !seen.has(key)) {
    if (rowKeys.has(key)) return key;
    seen.add(key);
    const thread = threadByKey.get(key);
    if (
      thread === undefined ||
      !followsSidebarTreeParent(sidebarTreeKind(thread, delegatedUnderParent))
    ) {
      return null;
    }
    key = parentKeyOf(thread, delegatedUnderParent);
  }
  return null;
}

export interface SidebarTreeRow<T> {
  readonly key: string;
  readonly thread: T;
  readonly kind: SidebarTreeKind | null;
  /** Indent steps, capped at 3. */
  readonly depth: number;
  /** The row this one sits under; null for a family's lead. */
  readonly parentKey: string | null;
}

export interface SidebarTreeProject<TGroup, T> {
  /** Null for threads whose project this client does not hold. */
  readonly group: TGroup | null;
  readonly rows: ReadonlyArray<SidebarTreeRow<T>>;
}

interface TreeGroup {
  readonly isScratch?: boolean | undefined;
  readonly memberProjectRefs: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: TreeThread["projectId"];
  }>;
}

interface Urgency {
  readonly rank: number;
  readonly activityMs: number;
}

const NO_URGENCY: Urgency = { rank: MARK_URGENCY.idle, activityMs: 0 };

function mostUrgent(left: Urgency, right: Urgency): Urgency {
  return {
    rank: Math.min(left.rank, right.rank),
    activityMs: Math.max(left.activityMs, right.activityMs),
  };
}

function compareUrgency(left: Urgency, right: Urgency): number {
  return left.rank - right.rank || right.activityMs - left.activityMs;
}

/** The root while it is listed here; otherwise the family's most recently active thread. */
function pickLead<T extends TreeThread>(
  family: readonly T[],
  byRecency: (left: T, right: T) => number,
): T {
  return (
    family.find((thread) => thread.id === thread.lineage.rootThreadId) ??
    family.toSorted(byRecency)[0]!
  );
}

/**
 * The threads tree: each section's threads as project → family → rows in display order.
 *
 * `members` are the subagents and side chats to place beside the listed threads. Each joins the
 * section of its nearest listed ancestor, and is left out when that ancestor is in none of
 * `sections` (pinned, snoozed, settled) or the chain is broken or cyclic.
 */
export function buildSidebarTree<
  TSection extends string,
  TGroup extends TreeGroup,
  T extends TreeThread,
>(input: {
  readonly sections: Readonly<Record<TSection, readonly T[]>>;
  readonly members: readonly T[];
  /** Every known thread, to walk ancestors that have no row. */
  readonly threads: readonly T[];
  readonly groups: readonly TGroup[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly localLastVisitedAtById: Readonly<Record<string, string>>;
  readonly now: string;
}): Record<TSection, Array<SidebarTreeProject<TGroup, T>>> {
  const { members, threads, groups, delegatedUnderParent, localLastVisitedAtById, now } = input;

  const groupByProject = new Map<string, TGroup>();
  for (const group of groups) {
    for (const ref of group.memberProjectRefs) {
      groupByProject.set(`${ref.environmentId}:${ref.projectId}`, group);
    }
  }
  const listedKeys = new Set<string>();
  for (const section in input.sections) {
    for (const thread of input.sections[section]) listedKeys.add(keyOf(thread));
  }
  const threadByKey = new Map(threads.map((thread) => [keyOf(thread), thread] as const));
  const memberByKey = new Map(members.map((member) => [keyOf(member), member] as const));

  const rowAboveMember = new Map<string, string | null>();
  const resolveRowAbove = (key: string, member: T): string | null => {
    const known = rowAboveMember.get(key);
    if (known !== undefined) return known;
    // A member reached again while it resolves is in a cycle.
    rowAboveMember.set(key, null);
    const seen = new Set<string>([key]);
    let above = parentKeyOf(member, delegatedUnderParent);
    while (above !== null && !seen.has(above)) {
      seen.add(above);
      const memberAbove = memberByKey.get(above);
      if (
        listedKeys.has(above) ||
        (memberAbove !== undefined && resolveRowAbove(above, memberAbove) !== null)
      ) {
        rowAboveMember.set(key, above);
        return above;
      }
      const ancestor: T | undefined = threadByKey.get(above);
      if (ancestor === undefined) {
        above = keyIn(member.environmentId, member.lineage.rootThreadId);
      } else if (sidebarTreeKind(ancestor, delegatedUnderParent) === "subagent") {
        above = parentKeyOf(ancestor, delegatedUnderParent);
      } else {
        // It is in another section, or is a parked side chat, and takes its members along.
        return null;
      }
    }
    return null;
  };
  const membersByRow = new Map<string, T[]>();
  for (const [key, member] of memberByKey) {
    const above = resolveRowAbove(key, member);
    if (above === null) continue;
    const siblings = membersByRow.get(above);
    if (siblings) siblings.push(member);
    else membersByRow.set(above, [member]);
  }

  const urgencyByKey = new Map<string, Urgency>();
  const urgencyOf = (thread: T): Urgency => {
    const key = keyOf(thread);
    const known = urgencyByKey.get(key);
    if (known !== undefined) return known;
    const lastVisitedAt = resolveThreadLastVisitedAt(
      thread.lastVisitedAt,
      localLastVisitedAtById[key],
    );
    const wokeAt = threadWokeAt(thread, { now });
    const mark = resolveSidebarTreeMark({
      status: resolveSidebarThreadStatus(thread),
      isUnread: hasUnseenCompletion({ ...thread, lastVisitedAt }),
      isWoke:
        wokeAt !== null &&
        (lastVisitedAt === undefined || Date.parse(lastVisitedAt) < Date.parse(wokeAt)),
    });
    const urgency = {
      rank: MARK_URGENCY[mark],
      activityMs: firstValidTimestampMs(resolveThreadActivityTimestamp(thread)),
    };
    urgencyByKey.set(key, urgency);
    return urgency;
  };
  const byRecency = (left: T, right: T) =>
    urgencyOf(right).activityMs - urgencyOf(left).activityMs ||
    left.id.localeCompare(right.id) ||
    left.environmentId.localeCompare(right.environmentId);

  const buildFamily = (family: readonly T[]) => {
    const rows: Array<SidebarTreeRow<T>> = [];
    let urgency = NO_URGENCY;
    const emit = (thread: T, depth: number, parentKey: string | null, forks: readonly T[]) => {
      const key = keyOf(thread);
      const kind = sidebarTreeKind(thread, delegatedUnderParent);
      rows.push({ key, thread, kind, depth: Math.min(depth, MAX_DEPTH), parentKey });
      urgency = mostUrgent(urgency, urgencyOf(thread));
      const children = [...forks, ...(membersByRow.get(key) ?? [])];
      for (const child of children.sort(byRecency)) emit(child, depth + 1, key, []);
    };
    const lead = pickLead(family, byRecency);
    emit(
      lead,
      0,
      null,
      family.filter((thread) => thread !== lead),
    );
    return { rows, urgency };
  };

  const buildSection = (listed: readonly T[]): Array<SidebarTreeProject<TGroup, T>> => {
    const projects = new Map<TGroup | null, Map<string, T[]>>();
    for (const thread of listed) {
      const group = groupByProject.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
      let families = projects.get(group);
      if (families === undefined) {
        families = new Map();
        projects.set(group, families);
      }
      const familyKey = keyIn(thread.environmentId, thread.lineage.rootThreadId);
      const family = families.get(familyKey);
      if (family) family.push(thread);
      else families.set(familyKey, [thread]);
    }
    // "No project" closes the list, then threads whose project is unknown here.
    const placeOf = (group: TGroup | null) => (group === null ? 2 : group.isScratch ? 1 : 0);
    return [...projects]
      .map(([group, families]) => {
        const built = [...families.values()]
          .map(buildFamily)
          .sort((left, right) => compareUrgency(left.urgency, right.urgency));
        return {
          group,
          rows: built.flatMap((family) => family.rows),
          urgency: built.reduce((total, family) => mostUrgent(total, family.urgency), NO_URGENCY),
        };
      })
      .sort(
        (left, right) =>
          placeOf(left.group) - placeOf(right.group) || compareUrgency(left.urgency, right.urgency),
      )
      .map(({ group, rows }) => ({ group, rows }));
  };

  const tree = {} as Record<TSection, Array<SidebarTreeProject<TGroup, T>>>;
  for (const section in input.sections) tree[section] = buildSection(input.sections[section]);
  return tree;
}

import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import {
  resolveSettledThreadTimestamp,
  resolveThreadActivityTimestamp,
} from "@t3tools/client-runtime/state/thread-sort";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import {
  isListedThreadLineage,
  isLiveSubagentShell,
  isSettledSubagentShell,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";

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

/** A subagent's result goes to its parent, so it is never fresh for the user. */
export function resolveSidebarTreeMark(input: {
  readonly kind: SidebarTreeKind | null;
  readonly status: SidebarThreadStatus;
  readonly isWoke: boolean;
  readonly isUnread: boolean;
}): SidebarTreeMark {
  if (input.status !== "ready") return STATUS_MARK[input.status];
  return input.isWoke ? "woke" : input.isUnread && input.kind !== "subagent" ? "fresh" : "idle";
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

/** Subagents and side chats sit under their own parent, not under the family's lead. */
export function followsSidebarTreeParent(kind: SidebarTreeKind | null): boolean {
  return kind === "subagent" || kind === "side-chat";
}

/** A live agent cannot settle; the server rejects it. */
export function canSettleSidebarTreeRow(
  thread: Pick<TreeThread, "source">,
  kind: SidebarTreeKind | null,
): boolean {
  return kind !== "subagent" || !isLiveSubagentShell(thread.source);
}

function parentKeyOf(thread: TreeThread, delegatedUnderParent: ReadonlySet<string>): string | null {
  if (
    thread.delegatedFrom != null &&
    isListedThreadLineage(thread.lineage) &&
    sidebarTreeKind(thread, delegatedUnderParent) === "subagent"
  ) {
    return keyIn(thread.delegatedFrom.environmentId, thread.delegatedFrom.threadId);
  }
  const { parentThreadId } = thread.lineage;
  return parentThreadId === null ? null : keyIn(thread.environmentId, parentThreadId);
}

function familyKeyOf(thread: TreeThread): string {
  return keyIn(thread.environmentId, thread.lineage.rootThreadId);
}

/** The thread the user made lead last; the server stamps each choice, so one family has one. */
function latestLead<T extends TreeThread>(left: T | null, right: T): T | null {
  if (right.leadAt == null) return left;
  if (left?.leadAt == null) return right;
  const order = right.leadAt.localeCompare(left.leadAt) || right.id.localeCompare(left.id);
  return order > 0 ? right : left;
}

export interface SidebarTreeActions {
  readonly makeLead: boolean;
  readonly nest: boolean;
  readonly unnest: boolean;
}

/**
 * What the user can change about a thread's place in its family. Nesting a lead would not show
 * until it stops leading, so a lead offers neither direction.
 */
export function resolveSidebarTreeActions<T extends TreeThread>(input: {
  readonly thread: T;
  readonly threads: readonly T[];
  readonly hasThread: (ref: ScopedThreadRef) => boolean;
  readonly delegatedUnderParent: ReadonlySet<string>;
}): SidebarTreeActions {
  const { thread, delegatedUnderParent } = input;
  const kind = sidebarTreeKind(thread, delegatedUnderParent);
  if (followsSidebarTreeParent(kind)) return { makeLead: false, nest: false, unnest: false };
  const family = input.threads.filter(
    (candidate) =>
      familyKeyOf(candidate) === familyKeyOf(thread) &&
      candidate.archivedAt === null &&
      !followsSidebarTreeParent(sidebarTreeKind(candidate, delegatedUnderParent)),
  );
  const lead = family.reduce<T | null>(latestLead, null);
  const isLead =
    lead === null ? thread.id === thread.lineage.rootThreadId : keyOf(lead) === keyOf(thread);
  const { parentThreadId } = thread.lineage;
  const isNested = thread.nested === true;
  return {
    makeLead: !isLead && family.length > 1,
    nest:
      kind === "fork" &&
      !isLead &&
      !isNested &&
      parentThreadId !== null &&
      input.hasThread(scopeThreadRef(thread.environmentId, parentThreadId)),
    unnest: kind === "fork" && !isLead && isNested,
  };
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

export type SidebarTreeSection = "active" | "working" | "settled";

/** Where a listed thread is. "settled" includes the threads its shelf does not show yet. */
export type SidebarTreePlace = SidebarTreeSection | "pinned" | "snoozed";

const SECTIONS: ReadonlyArray<SidebarTreeSection> = ["active", "working", "settled"];

export interface SidebarTreeRow<T> {
  readonly type: "thread";
  readonly key: string;
  readonly thread: T;
  readonly kind: SidebarTreeKind | null;
  /** Indent steps, capped at 3. */
  readonly depth: number;
  /** The id of the row this one sits under; null for a family's lead. */
  readonly parentKey: string | null;
  /** A parent whose own place is elsewhere: a dim line that is not counted. */
  readonly isContext: boolean;
}

/** Stands for a parent's settled agents that are not shown. */
export interface SidebarTreeMoreRow {
  readonly type: "more";
  readonly parentRef: ScopedThreadRef;
  readonly parentKey: string;
  readonly depth: number;
  readonly count: number;
}

export interface SidebarTreeProject<TGroup, T> {
  /** Null for threads whose project this client does not hold. */
  readonly group: TGroup | null;
  readonly rows: ReadonlyArray<SidebarTreeRow<T> | SidebarTreeMoreRow>;
}

/** The rows whose own place is in these projects, in display order. */
export function sidebarTreeThreadRows<T>(
  projects: ReadonlyArray<SidebarTreeProject<unknown, T>>,
): ReadonlyArray<SidebarTreeRow<T>> {
  return projects.flatMap(({ rows }) =>
    rows.filter((row): row is SidebarTreeRow<T> => row.type === "thread" && !row.isContext),
  );
}

export function sidebarTreeContextId(section: SidebarTreeSection, key: string): string {
  return `context:${section}:${key}`;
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

interface TreeNode<T> {
  readonly key: string;
  readonly thread: T;
  readonly kind: SidebarTreeKind | null;
  readonly isContext: boolean;
  readonly children: Array<TreeNode<T>>;
}

/** The user's lead, else the root, while it shows here; otherwise the most recently active thread. */
function pickLead<T extends TreeThread>(
  family: ReadonlyArray<TreeNode<T>>,
  chosenKey: string | undefined,
  byRecency: (left: TreeNode<T>, right: TreeNode<T>) => number,
): TreeNode<T> {
  return (
    family.find(({ key }) => key === chosenKey) ??
    family.find(({ thread }) => thread.id === thread.lineage.rootThreadId) ??
    family.toSorted(
      (left, right) => Number(left.isContext) - Number(right.isContext) || byRecency(left, right),
    )[0]!
  );
}

/** Places the agents, side chats and nested forks among the rest, for one build of the tree. */
function makeTreePlacement<T extends TreeThread>(input: {
  readonly sections: Readonly<Record<SidebarTreeSection, readonly T[]>>;
  readonly places: ReadonlyMap<string, SidebarTreePlace>;
  readonly threads: readonly T[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly agentEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly workingShelfEnabled: boolean;
  /** Needs an answer, or has a fresh result or a failure. */
  readonly isProminent: (thread: T) => boolean;
}) {
  const { places, delegatedUnderParent } = input;
  const threadByKey = new Map(input.threads.map((thread) => [keyOf(thread), thread] as const));
  const kindOf = (thread: T) => sidebarTreeKind(thread, delegatedUnderParent);
  const isMember = (thread: T) => followsSidebarTreeParent(kindOf(thread));
  // Without its finished siblings, an idle agent would show by the accident of who holds it.
  const isSkipped = (thread: T) =>
    !input.agentEnvironmentIds.has(thread.environmentId) &&
    kindOf(thread) === "subagent" &&
    !isLiveSubagentShell(thread.source);

  const leads = new Map<string, T>();
  for (const thread of input.threads) {
    if (thread.leadAt == null || isMember(thread) || !places.has(keyOf(thread))) continue;
    const familyKey = familyKeyOf(thread);
    leads.set(familyKey, latestLead(leads.get(familyKey) ?? null, thread) ?? thread);
  }
  const leadKeyOf = (thread: T): string | undefined => {
    const lead = leads.get(familyKeyOf(thread));
    return lead === undefined ? undefined : keyOf(lead);
  };

  /** The nearest held thread above, past skipped agents; a member whose parent is gone has its root. */
  const memberParentOf = (member: T): T | null => {
    const seen = new Set<string>([keyOf(member)]);
    let key = parentKeyOf(member, delegatedUnderParent);
    while (key !== null && !seen.has(key)) {
      seen.add(key);
      const parent = threadByKey.get(key);
      if (parent === undefined) key = keyIn(member.environmentId, member.lineage.rootThreadId);
      else if (isSkipped(parent)) key = parentKeyOf(parent, delegatedUnderParent);
      else return parent;
    }
    return null;
  };

  // Each walk up marks a thread before it resolves, so a cycle ends at the mark.
  const ancestors = new Map<string, T | null>();
  const listedAncestorOf = (member: T): T | null => {
    const key = keyOf(member);
    const known = ancestors.get(key);
    if (known !== undefined) return known;
    ancestors.set(key, null);
    const parent = memberParentOf(member);
    const ancestor = parent === null || !isMember(parent) ? parent : listedAncestorOf(parent);
    ancestors.set(key, ancestor);
    return ancestor;
  };

  /** The parent a fork is nested under; null while it leads, or when its parent has no place here. */
  const nestParents = new Map<string, T | null>();
  const resolving = new Set<string>();
  const nestParentOf = (fork: T): T | null => {
    const key = keyOf(fork);
    if (fork.nested !== true || kindOf(fork) !== "fork" || leadKeyOf(fork) === key) return null;
    const known = nestParents.get(key);
    if (known !== undefined) return known;
    resolving.add(key);
    let parent = threadByKey.get(parentKeyOf(fork, delegatedUnderParent) ?? "") ?? null;
    if (parent !== null && isSkipped(parent)) parent = memberParentOf(parent);
    const listed = parent !== null && isMember(parent) ? listedAncestorOf(parent) : parent;
    if (listed === null || !places.has(keyOf(listed)) || resolving.has(keyOf(listed))) {
      parent = null;
    } else {
      nestParentOf(listed);
    }
    resolving.delete(key);
    nestParents.set(key, parent);
    return parent;
  };
  const parentOf = (thread: T) =>
    isMember(thread) ? memberParentOf(thread) : nestParentOf(thread);

  const settled = new Map<string, boolean>();
  const isSettled = (thread: T): boolean => {
    if (thread.settledOverride !== null) return thread.settledOverride === "settled";
    if (!isMember(thread)) return nestParentOf(thread) !== null && sectionOf(thread) === "settled";
    const key = keyOf(thread);
    const known = settled.get(key);
    if (known !== undefined) return known;
    settled.set(key, false);
    const parent = memberParentOf(thread);
    const isParentSettled = parent !== null && isSettled(parent);
    settled.set(key, isParentSettled);
    return isParentSettled;
  };

  const memberSections = new Map<string, SidebarTreeSection | null>();
  for (const section of SECTIONS) {
    for (const thread of input.sections[section]) {
      if (nestParentOf(thread) === null) memberSections.set(keyOf(thread), section);
    }
  }
  const sectionOf = (thread: T): SidebarTreeSection | null => {
    const key = keyOf(thread);
    const known = memberSections.get(key);
    if (known !== undefined) return known;
    if (!isMember(thread)) {
      const place = places.get(key) ?? "snoozed";
      if (place === "snoozed") return null;
      const parent = nestParentOf(thread);
      const section =
        parent === null || place === "pinned" || place === "settled"
          ? place
          : resolveNestedSection(thread, parent, place);
      const shown = section === "pinned" ? "active" : section;
      memberSections.set(key, shown);
      return shown;
    }
    memberSections.set(key, null);
    const section = resolveMemberSection(thread);
    memberSections.set(key, section);
    return section;
  };
  /** A nested fork stays with its parent, unless it would hide what the user has to see. */
  const resolveNestedSection = (
    fork: T,
    parent: T,
    place: "active" | "working",
  ): SidebarTreeSection => {
    if (input.isProminent(fork)) return "active";
    if (isSettled(parent)) {
      if (place === "working" || isLiveSubagentShell(fork.source)) return place;
      return fork.settledOverride === "active" ? "active" : "settled";
    }
    const section = sectionOf(parent);
    // A snoozed parent and a finished agent have no section the fork could share.
    return section === null || section === "settled" ? place : section;
  };
  const resolveMemberSection = (member: T): SidebarTreeSection | null => {
    const parent = memberParentOf(member);
    const ancestor = listedAncestorOf(member);
    const place = ancestor === null ? undefined : places.get(keyOf(ancestor));
    if (parent === null || place === undefined || isSkipped(member)) return null;
    const isAgent = kindOf(member) === "subagent";
    const isParentSettled = isSettled(parent);
    if (isAgent || isParentSettled) {
      const status = resolveSidebarThreadStatus(member);
      if (status === "approval" || status === "input" || status === "request") return "active";
      if (isLiveSubagentShell(member.source)) {
        return input.workingShelfEnabled ? "working" : "active";
      }
    }
    if (place === "snoozed") return null;
    if (isAgent) {
      return isSettledSubagentShell(
        { creationSource: member.source.creationSource, settledOverride: member.settledOverride },
        isParentSettled,
      )
        ? "settled"
        : "active";
    }
    if (isParentSettled) return member.settledOverride === "active" ? "active" : "settled";
    return sectionOf(parent);
  };

  return { isMember, parentOf, nestParentOf, listedAncestorOf, sectionOf, leadKeyOf };
}

/**
 * Each section's threads as project → family → rows. `sections` holds the threads whose section is
 * decided, settled side chats included, except that a nested fork shows with its parent; `members`
 * are the other agents and side chats, left out when their listed ancestor is not in `places`. A
 * member or nested fork brings its parent as context, another fork never.
 */
export function buildSidebarTree<TGroup extends TreeGroup, T extends TreeThread>(input: {
  readonly sections: Readonly<Record<SidebarTreeSection, readonly T[]>>;
  readonly places: ReadonlyMap<string, SidebarTreePlace>;
  readonly members: readonly T[];
  /** Every known thread, to walk ancestors that have no row. */
  readonly threads: readonly T[];
  readonly groups: readonly TGroup[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  /** Environments that serve finished agents; agents of the others show only while live. */
  readonly agentEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly workingShelfEnabled: boolean;
  /** Per parent, how many settled agents it has, including those this client does not hold. */
  readonly settledAgentCounts: ReadonlyMap<string, number>;
  /** Settled agents shown per parent, except under `expandedParents`. */
  readonly settledAgentLimit: number;
  readonly expandedParents: ReadonlySet<string>;
  /** Keeps its row even when its settled parent is not shown. */
  readonly openThreadKey?: string | null;
  readonly localLastVisitedAtById: Readonly<Record<string, string>>;
  readonly now: string;
}): Record<SidebarTreeSection, Array<SidebarTreeProject<TGroup, T>>> {
  const { places, localLastVisitedAtById, now } = input;
  const kindOf = (thread: T) => sidebarTreeKind(thread, input.delegatedUnderParent);

  const groupByProject = new Map<string, TGroup>();
  for (const group of input.groups) {
    for (const ref of group.memberProjectRefs) {
      groupByProject.set(`${ref.environmentId}:${ref.projectId}`, group);
    }
  }

  const urgencyByKey = new Map<string, Urgency & { readonly mark: SidebarTreeMark }>();
  const urgencyOf = (thread: T) => {
    const key = keyOf(thread);
    const known = urgencyByKey.get(key);
    if (known !== undefined) return known;
    const lastVisitedAt = resolveThreadLastVisitedAt(
      thread.lastVisitedAt,
      localLastVisitedAtById[key],
    );
    const wokeAt = threadWokeAt(thread, { now });
    const mark = resolveSidebarTreeMark({
      kind: kindOf(thread),
      status: resolveSidebarThreadStatus(thread),
      isUnread: hasUnseenCompletion({ ...thread, lastVisitedAt }),
      isWoke:
        wokeAt !== null &&
        (lastVisitedAt === undefined || Date.parse(lastVisitedAt) < Date.parse(wokeAt)),
    });
    const urgency = {
      mark,
      rank: MARK_URGENCY[mark],
      activityMs: firstValidTimestampMs(resolveThreadActivityTimestamp(thread)),
    };
    urgencyByKey.set(key, urgency);
    return urgency;
  };
  const { isMember, parentOf, nestParentOf, listedAncestorOf, sectionOf, leadKeyOf } =
    makeTreePlacement({
      ...input,
      isProminent: (thread) => isSidebarTreeMarkProminent(urgencyOf(thread).mark),
    });
  const settledUrgencyOf = (thread: T): Urgency => ({
    rank: NO_URGENCY.rank,
    activityMs: firstValidTimestampMs(resolveSettledThreadTimestamp(thread)),
  });

  const buildSection = (section: SidebarTreeSection): Array<SidebarTreeProject<TGroup, T>> => {
    const urgencyIn = section === "settled" ? settledUrgencyOf : urgencyOf;
    const byRecency = ({ thread: left }: TreeNode<T>, { thread: right }: TreeNode<T>) =>
      urgencyIn(right).activityMs - urgencyIn(left).activityMs ||
      left.id.localeCompare(right.id) ||
      left.environmentId.localeCompare(right.environmentId);

    const nodes = new Map<string, TreeNode<T>>();
    const addNode = (thread: T, isContext: boolean) => {
      const key = keyOf(thread);
      const node: TreeNode<T> = { key, thread, kind: kindOf(thread), isContext, children: [] };
      nodes.set(key, node);
      return node;
    };
    const decided = new Set<string>();
    for (const from of SECTIONS) {
      for (const thread of input.sections[from]) {
        const shownIn = nestParentOf(thread) === null ? from : sectionOf(thread);
        if (shownIn !== section) continue;
        const { key } = addNode(thread, false);
        if (from === section) decided.add(key);
      }
    }
    for (const member of input.members) {
      if (!nodes.has(keyOf(member)) && sectionOf(member) === section) addNode(member, false);
    }
    const placed = [...nodes.values()];

    const listed: Array<TreeNode<T>> = [];
    const listedParentOf = (thread: T): T | null => {
      if (isMember(thread)) return listedAncestorOf(thread);
      const parent = nestParentOf(thread);
      return parent !== null && isMember(parent) ? listedAncestorOf(parent) : parent;
    };
    /** A settled thread that its shelf does not show yet brings nothing that goes with it either. */
    const isShown = (thread: T): boolean => {
      const key = keyOf(thread);
      const place = places.get(key);
      if (place === undefined) return false;
      if (section !== "settled" || decided.has(key) || sectionOf(thread) !== "settled") return true;
      const parent = place === "settled" ? null : listedParentOf(thread);
      return parent !== null && isShown(parent);
    };
    /** Links a row to its parent's, adding parents as context up to one with a row. */
    const attach = (member: TreeNode<T>) => {
      let child = member;
      let parent = parentOf(child.thread);
      while (parent !== null) {
        const held = nodes.get(keyOf(parent));
        if (held !== undefined) {
          held.children.push(child);
          return;
        }
        const context = addNode(parent, true);
        context.children.push(child);
        child = context;
        parent = parentOf(child.thread);
      }
      listed.push(child);
    };
    for (const node of placed) {
      const isNested = nestParentOf(node.thread) !== null;
      if (!isMember(node.thread) && !isNested) {
        listed.push(node);
        continue;
      }
      const listedParent = listedParentOf(node.thread);
      if (listedParent !== null && isShown(listedParent)) attach(node);
      // The shelf counts its own threads and side chats, so one keeps its row without its parent.
      else if (decided.has(node.key) || node.key === input.openThreadKey) listed.push(node);
    }

    const buildFamily = (family: ReadonlyArray<TreeNode<T>>) => {
      const rows: Array<SidebarTreeRow<T> | SidebarTreeMoreRow> = [];
      let urgency = NO_URGENCY;
      const emit = (
        node: TreeNode<T>,
        depth: number,
        parentKey: string | null,
        forks: ReadonlyArray<TreeNode<T>>,
      ) => {
        const { children: ownChildren, ...row } = node;
        rows.push({ type: "thread", ...row, depth: Math.min(depth, MAX_DEPTH), parentKey });
        if (!node.isContext) urgency = mostUrgent(urgency, urgencyIn(node.thread));
        const rowId = node.isContext ? sidebarTreeContextId(section, node.key) : node.key;
        const children = [...forks, ...ownChildren].sort(byRecency);
        const agents =
          section === "settled"
            ? children.filter((child) => child.kind === "subagent" && !child.isContext)
            : [];
        const hidden = new Set(
          input.expandedParents.has(node.key) ? [] : agents.slice(input.settledAgentLimit),
        );
        for (const child of children) {
          if (!hidden.has(child)) emit(child, depth + 1, rowId, []);
        }
        if (section !== "settled") return;
        const total = Math.max(agents.length, input.settledAgentCounts.get(node.key) ?? 0);
        const count = total - (agents.length - hidden.size);
        if (count === 0) return;
        rows.push({
          type: "more",
          parentRef: scopeThreadRef(node.thread.environmentId, node.thread.id),
          parentKey: rowId,
          depth: Math.min(depth + 1, MAX_DEPTH),
          count,
        });
      };
      const lead = pickLead(family, leadKeyOf(family[0]!.thread), byRecency);
      emit(
        lead,
        0,
        null,
        family.filter((node) => node !== lead),
      );
      return { rows, urgency };
    };

    const projects = new Map<TGroup | null, Map<string, Array<TreeNode<T>>>>();
    for (const node of listed) {
      const { thread } = node;
      const group = groupByProject.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
      let families = projects.get(group);
      if (families === undefined) {
        families = new Map();
        projects.set(group, families);
      }
      const familyKey = familyKeyOf(thread);
      const family = families.get(familyKey);
      if (family) family.push(node);
      else families.set(familyKey, [node]);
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

  return {
    active: buildSection("active"),
    working: buildSection("working"),
    settled: buildSection("settled"),
  };
}

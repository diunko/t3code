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
  type ThreadTreeParent,
} from "@t3tools/contracts";
import {
  canMoveInThreadTree,
  compareThreadAge,
  makeThreadTree,
  resolveThreadBranch,
  threadResultAtMs,
  withoutLoops,
} from "@t3tools/shared/threadTree";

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

/** Subagents and side chats stay under their parent; the user cannot move them. */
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

type FindThread<T> = (ref: ScopedThreadRef) => T | null | undefined;

/** Each thread's place in the outline. A task delegated from a linked environment hangs there. */
function makeTreePositions<T extends TreeThread>(
  find: FindThread<T>,
  delegatedUnderParent: ReadonlySet<string>,
) {
  return makeThreadTree<T>(
    (near, threadId) => find(scopeThreadRef(near.environmentId, threadId)) ?? undefined,
    (thread) => {
      const { delegatedFrom } = thread;
      if (
        delegatedFrom == null ||
        !isListedThreadLineage(thread.lineage) ||
        sidebarTreeKind(thread, delegatedUnderParent) !== "subagent"
      ) {
        return undefined;
      }
      const parent = find(scopeThreadRef(delegatedFrom.environmentId, delegatedFrom.threadId));
      return parent == null || parent.archivedAt !== null ? null : parent;
    },
  );
}

/** What Outdent, Indent and Promote do to a thread; left out where it cannot move that way. */
export interface SidebarTreeActions {
  readonly outdent?: ThreadTreeParent | null;
  readonly indent?: ThreadTreeParent | null;
  readonly promote?: {
    readonly parentThreadId: ThreadId;
    readonly treeParent: ThreadTreeParent | null;
    readonly parentTreeParent: ThreadTreeParent | null;
  };
}

export function resolveSidebarTreeActions<T extends TreeThread>(
  thread: T,
  find: FindThread<T>,
  delegatedUnderParent: ReadonlySet<string>,
  now: Date,
): SidebarTreeActions {
  if (!canMoveInThreadTree(thread)) return {};
  const tree = makeTreePositions(find, delegatedUnderParent);
  const { parentOf, originOf, outdentedFrom, isUnder, isFrom, placeUnder } = tree;
  const isLocal = ({ environmentId }: T) => environmentId === thread.environmentId;
  const parent = parentOf(thread);
  const above = parent === null ? null : parentOf(parent);
  const origin = thread.treeParent == null ? null : originOf(thread);
  /** One level back along its origin's path, skipping what only a promote put on it. */
  const indentUnder = (from: T): T => {
    const beside = outdentedFrom(thread);
    let under = from;
    for (let level = beside && from; level !== null; level = parentOf(level)) {
      if (isLocal(level) && isFrom(thread, level.id)) under = level;
      if (level === beside) break;
    }
    return under;
  };
  const promotion = tree.promotionOf(thread, now.getTime());
  return {
    ...(parent !== null && (above === null || isLocal(above))
      ? { outdent: placeUnder(thread, above) }
      : {}),
    // Not where it would make a loop, nor where its origin is above it: that way is left.
    ...(origin !== null && origin !== parent && !isUnder(origin, thread) && !isUnder(thread, origin)
      ? { indent: placeUnder(thread, indentUnder(origin)) }
      : {}),
    ...(promotion === null
      ? {}
      : {
          promote: {
            parentThreadId: promotion.parent.id,
            treeParent: promotion.treeParent,
            parentTreeParent: promotion.parentTreeParent,
          },
        }),
  };
}

/** Whether a thread hangs under another one, at any depth. */
export function isUnderSidebarTreeThread<T extends TreeThread>(
  thread: T,
  topKey: string,
  find: FindThread<T>,
  delegatedUnderParent: ReadonlySet<string>,
): boolean {
  const { parentOf } = makeTreePositions(find, delegatedUnderParent);
  let above = parentOf(thread);
  while (above !== null && keyOf(above) !== topKey) above = parentOf(above);
  return above !== null;
}

/** The row standing for an open thread: its own, or that of its nearest ancestor with one. */
export function resolveSidebarTreeRowKey(input: {
  readonly threadKey: string;
  readonly threads: readonly TreeThread[];
  readonly rowKeys: ReadonlySet<string>;
  readonly delegatedUnderParent: ReadonlySet<string>;
}): string | null {
  const { threadKey, threads, rowKeys, delegatedUnderParent } = input;
  const threadByKey = new Map(threads.map((thread) => [keyOf(thread), thread] as const));
  const { parentOf } = makeTreePositions(
    (ref) => threadByKey.get(scopedThreadKey(ref)),
    delegatedUnderParent,
  );
  let thread = threadByKey.get(threadKey) ?? null;
  while (thread !== null && !rowKeys.has(keyOf(thread))) {
    const isMember = followsSidebarTreeParent(sidebarTreeKind(thread, delegatedUnderParent));
    thread = isMember ? parentOf(thread) : null;
  }
  return thread === null ? null : keyOf(thread);
}

export type SidebarTreeSection = "active" | "working" | "settled";

/** Where a thread belongs by itself. "settled" includes the threads its shelf does not show yet. */
export type SidebarTreePlace = SidebarTreeSection | "pinned" | "snoozed";

export interface SidebarTreeRow<T> {
  readonly type: "thread";
  readonly key: string;
  readonly thread: T;
  readonly kind: SidebarTreeKind | null;
  readonly depth: number;
  /** The id of the row this one sits under; null at the top level. */
  readonly parentKey: string | null;
  /** A ghost: a dim line, not counted, that holds the place of a parent in another section. */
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
  /** Its own, then its branch's once measured; a ghost has none of its own. */
  urgency: Urgency;
}

/** Such an agent is never behind "N more". */
function holdsOthers(node: TreeNode<unknown>): boolean {
  return node.children.some((child) => child.kind !== "subagent" || holdsOthers(child));
}

/**
 * Each section's threads as project → outline. A thread hangs under its tree parent in every section,
 * with a ghost for each ancestor whose row is elsewhere.
 */
export function buildSidebarTree<TGroup extends TreeGroup, T extends TreeThread>(input: {
  /** Every known thread. */
  readonly threads: readonly T[];
  /** The places of the listed threads and parked side chats in scope. */
  readonly places: ReadonlyMap<string, SidebarTreePlace>;
  /** The settled ones that their shelf shows. */
  readonly shownSettled: ReadonlySet<string>;
  readonly openThreadKey: string | null;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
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
  readonly localLastVisitedAtById: Readonly<Record<string, string>>;
  readonly now: string;
}): Record<SidebarTreeSection, Array<SidebarTreeProject<TGroup, T>>> {
  const { places, localLastVisitedAtById, now } = input;
  const threadByKey = new Map(input.threads.map((thread) => [keyOf(thread), thread] as const));
  const kindOf = (thread: T) => sidebarTreeKind(thread, input.delegatedUnderParent);
  const isMember = (thread: T) => followsSidebarTreeParent(kindOf(thread));
  const { parentOf, outdentedFrom, isPromotedOver, isFrom } = makeTreePositions<T>(
    (ref) => threadByKey.get(scopedThreadKey(ref)),
    input.delegatedUnderParent,
  );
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
  const settledUrgencyOf = (thread: T): Urgency => ({
    rank: NO_URGENCY.rank,
    activityMs: firstValidTimestampMs(resolveSettledThreadTimestamp(thread)),
  });

  /** An agent or side chat is in scope with the thread it belongs to. */
  const isInScope = (member: T): boolean => {
    const parent = parentOf(member);
    if (parent !== null) return isMember(parent) ? isInScope(parent) : places.has(keyOf(parent));
    return input.scopedProjectKeys?.has(`${member.environmentId}:${member.projectId}`) ?? true;
  };
  const placeOf = (thread: T): SidebarTreePlace | null => {
    const place = places.get(keyOf(thread));
    if (place !== undefined) return place;
    if (!isMember(thread) || thread.archivedAt !== null || !isInScope(thread)) return null;
    const { mark } = urgencyOf(thread);
    if (mark === "question" || mark === "approval") return "active";
    if (isLiveSubagentShell(thread.source)) return input.workingShelfEnabled ? "working" : "active";
    // Archiving or deleting a thread leaves its finished agents and side chats nothing to hang on.
    if (parentOf(thread) === null) return null;
    if (kindOf(thread) === "side-chat") return "active";
    // Without its finished siblings, an idle agent would show by the accident of who holds it.
    if (!input.agentEnvironmentIds.has(thread.environmentId)) return null;
    return isSettledSubagentShell(
      { creationSource: thread.source.creationSource, settledOverride: thread.settledOverride },
      { inSettledBranch: false, failed: mark === "failed" },
    )
      ? "settled"
      : "active";
  };
  const newsAtMs = (thread: T): number => {
    const { mark } = urgencyOf(thread);
    if (mark === "question" || mark === "approval" || mark === "working") return Infinity;
    if (isLiveSubagentShell(thread.source)) return Infinity;
    const { latestRun } = thread;
    const failed = mark === "failed";
    const resultAtMs = threadResultAtMs({
      isAgent: kindOf(thread) === "subagent",
      failed,
      completedAt: failed && latestRun?.status !== "failed" ? null : latestRun?.completedAt,
    });
    return Math.max(resultAtMs, firstValidTimestampMs(threadWokeAt(thread, { now })));
  };
  const branchOf = (thread: T) =>
    resolveThreadBranch(thread, {
      parentOf,
      // Without a row in Snoozed there is nothing to wake, so nothing is hidden.
      isSnoozed: (top) => places.get(keyOf(top)) === "snoozed",
      newsAtMs,
    });
  const sectionOf = (thread: T): SidebarTreeSection | null => {
    const place = placeOf(thread);
    if (place === null || place === "pinned" || place === "snoozed") return null;
    if (place === "working" || thread.settledOverride === "settled") return place;
    const branch = branchOf(thread);
    if (branch === null) return place;
    return branch.state === "settled" ? "settled" : null;
  };
  /** What goes along with a settled thread waits for its shelf to show that one. */
  const isShown = (thread: T): boolean => {
    const key = keyOf(thread);
    if (places.get(key) === "settled") return input.shownSettled.has(key);
    if (key === input.openThreadKey) return true;
    const above = branchOf(thread)?.top ?? (isMember(thread) ? parentOf(thread) : null);
    return above === null || isShown(above);
  };

  const threadsIn: Record<SidebarTreeSection, T[]> = { active: [], working: [], settled: [] };
  for (const thread of threadByKey.values()) {
    const section = sectionOf(thread);
    if (section !== null && (section !== "settled" || isShown(thread))) {
      threadsIn[section].push(thread);
    }
  }

  const buildSection = (section: SidebarTreeSection): Array<SidebarTreeProject<TGroup, T>> => {
    const urgencyIn = section === "settled" ? settledUrgencyOf : urgencyOf;
    const nodes = new Map<string, TreeNode<T>>();
    const addNode = (thread: T, isContext: boolean): TreeNode<T> => {
      const key = keyOf(thread);
      const urgency = isContext ? NO_URGENCY : urgencyIn(thread);
      const node = { key, thread, kind: kindOf(thread), isContext, children: [], urgency };
      nodes.set(key, node);
      return node;
    };
    const topLevel: Array<TreeNode<T>> = [];
    for (const placed of threadsIn[section].map((thread) => addNode(thread, false))) {
      let node = placed;
      let isLinked = false;
      while (!isLinked) {
        const parent = parentOf(node.thread);
        const held = parent === null ? undefined : nodes.get(keyOf(parent));
        const parentNode = parent === null ? null : (held ?? addNode(parent, true));
        (parentNode?.children ?? topLevel).push(node);
        isLinked = parentNode === null || held !== undefined;
        node = parentNode ?? node;
      }
    }

    const measure = (node: TreeNode<T>): Urgency => {
      node.urgency = node.children.map(measure).reduce(mostUrgent, node.urgency);
      return node.urgency;
    };
    /**
     * Promoted-over ones first, the last one passed leading: it has the fewest lineage ancestors
     * among them. Then what was outdented from those, and the others with the most urgent branch
     * first. An outdented one goes with the one it came out of.
     */
    const arrange = (siblings: ReadonlyArray<TreeNode<T>>): Array<TreeNode<T>> => {
      const among = new Set(siblings);
      const passed = new Set(siblings.filter(({ thread }) => isPromotedOver(thread)));
      const depthOf = ({ thread }: TreeNode<T>) =>
        [...passed].filter((other) => isFrom(thread, other.thread.id)).length;
      const compareIds = (left: T, right: T) =>
        left.id.localeCompare(right.id) || left.environmentId.localeCompare(right.environmentId);
      const first = [...passed]
        .map((node) => ({ node, depth: depthOf(node) }))
        .sort(
          (left, right) =>
            left.depth - right.depth || compareIds(left.node.thread, right.node.thread),
        )
        .map(({ node }) => node);
      const leaderOf = withoutLoops<TreeNode<T>>(
        (node) => {
          const from = passed.has(node) ? null : outdentedFrom(node.thread);
          const leader = from === null ? undefined : nodes.get(keyOf(from));
          return leader === undefined || !among.has(leader) ? null : leader;
        },
        // A promoted thread and the one it passed, outdented since, came out of each other.
        (loop) => [...loop].sort((left, right) => compareThreadAge(right.thread, left.thread))[0]!,
      );
      const followers = new Map<TreeNode<T> | null, Array<TreeNode<T>>>();
      for (const node of siblings) {
        const leader = leaderOf(node);
        followers.set(leader, [...(followers.get(leader) ?? []), node]);
      }
      const weigh = (node: TreeNode<T>): Urgency =>
        (followers.get(node) ?? []).map(weigh).reduce(mostUrgent, node.urgency);
      const flatten = (group: ReadonlyArray<TreeNode<T>>): Array<TreeNode<T>> =>
        group
          .map((node) => ({ node, urgency: weigh(node) }))
          .sort(
            (left, right) =>
              compareUrgency(left.urgency, right.urgency) ||
              compareIds(left.node.thread, right.node.thread),
          )
          .flatMap(({ node }) => [node, ...flatten(followers.get(node) ?? [])]);
      return [
        ...first,
        ...first.flatMap((node) => flatten(followers.get(node) ?? [])),
        ...flatten((followers.get(null) ?? []).filter((node) => !passed.has(node))),
      ];
    };

    const rowsOf = (siblings: ReadonlyArray<TreeNode<T>>) => {
      const rows: Array<SidebarTreeRow<T> | SidebarTreeMoreRow> = [];
      const emit = (node: TreeNode<T>, depth: number, parentKey: string | null) => {
        const { key, thread, kind, isContext } = node;
        rows.push({ type: "thread", key, thread, kind, depth, parentKey, isContext });
        const rowId = isContext ? sidebarTreeContextId(section, key) : key;
        const children = arrange(node.children);
        const agents =
          section === "settled"
            ? children.filter((child) => child.kind === "subagent" && !child.isContext)
            : [];
        const hidden = new Set(
          input.expandedParents.has(key)
            ? []
            : agents.slice(input.settledAgentLimit).filter((agent) => !holdsOthers(agent)),
        );
        for (const child of children) {
          if (!hidden.has(child)) emit(child, depth + 1, rowId);
        }
        if (section !== "settled") return;
        const total = Math.max(agents.length, input.settledAgentCounts.get(key) ?? 0);
        const count = total - (agents.length - hidden.size);
        if (count === 0) return;
        rows.push({
          type: "more",
          parentRef: scopeThreadRef(thread.environmentId, thread.id),
          parentKey: rowId,
          depth: depth + 1,
          count,
        });
      };
      for (const node of arrange(siblings)) emit(node, 0, null);
      return rows;
    };

    const projects = new Map<TGroup | null, Array<TreeNode<T>>>();
    for (const node of topLevel) {
      const { environmentId, projectId } = node.thread;
      const group = groupByProject.get(`${environmentId}:${projectId}`) ?? null;
      const held = projects.get(group);
      if (held) held.push(node);
      else projects.set(group, [node]);
    }
    // "No project" closes the list, then threads whose project is unknown here.
    const orderOf = (group: TGroup | null) => (group === null ? 2 : group.isScratch ? 1 : 0);
    return [...projects]
      .map(([group, siblings]) => {
        const urgency = siblings.map(measure).reduce(mostUrgent, NO_URGENCY);
        return { group, rows: rowsOf(siblings), urgency };
      })
      .sort(
        (left, right) =>
          orderOf(left.group) - orderOf(right.group) || compareUrgency(left.urgency, right.urgency),
      )
      .map(({ group, rows }) => ({ group, rows }));
  };

  return {
    active: buildSection("active"),
    working: buildSection("working"),
    settled: buildSection("settled"),
  };
}

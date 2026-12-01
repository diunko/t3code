import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ThreadTreeParent,
} from "@t3tools/contracts";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { makeThreadTree } from "@t3tools/shared/threadTree";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../test-fixtures";
import type { Thread } from "../types";
import {
  buildSidebarTree,
  type SidebarTreeActions,
  type SidebarTreePlace,
  type SidebarTreeProject,
  isSidebarTreeMarkProminent,
  resolveSidebarTreeActions,
  resolveSidebarTreeMark,
  resolveSidebarTreeRowKey,
  sidebarTreeContextId,
} from "./Sidebar.tree";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const none: ReadonlySet<string> = new Set();

type Spec = {
  readonly id: string;
  readonly root?: string;
  readonly parent?: string;
  readonly kind?: "fork" | "subagent" | "side-chat";
  readonly project?: string;
  readonly environmentId?: EnvironmentId;
  /** Hour of the latest message. */
  readonly at?: number;
  readonly state?: "input" | "failed" | "running" | "unread" | "woke" | "snoozed" | "summarizing";
  /** A subagent spawned by its provider; others are delegates. */
  readonly native?: true;
  readonly live?: true;
  readonly override?: "settled" | "active";
  /** Its settle or snooze took the branch. */
  readonly branch?: true;
  /** Hour of a branch settle; the other way around, when it was snoozed. */
  readonly since?: number;
  /** Hour of a failure; unknown when left out. */
  readonly failedAt?: number;
  /** Hour it was un-settled; after the others' settle or snooze when left out. */
  readonly unsettled?: number;
  /** Hour it was created; before the others' settle or snooze when left out. */
  readonly created?: number;
  /** Hour the user moved it. */
  readonly movedAt?: number;
  readonly moved?: string;
  readonly overrides?: Partial<Thread>;
};

function runtime(status: NonNullable<Thread["runtime"]>["status"]): Thread["runtime"] {
  return {
    status,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: null,
    lastError: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

const run = (status: "completed" | "failed", at: string): Thread["latestRun"] => ({
  runId: "run" as never,
  status,
  requestedAt: at,
  startedAt: at,
  completedAt: at,
  assistantMessageId: null,
});

const atHour = (hour: number) => `2026-01-01T${String(hour).padStart(2, "0")}:00:00.000Z`;

function thread(spec: Spec): Thread {
  const at = atHour(spec.at ?? 0);
  const since = atHour(spec.since ?? 10);
  const shell = makeThreadFixture({
    id: ThreadId.make(spec.id),
    environmentId: spec.environmentId ?? local,
    projectId: ProjectId.make(spec.project ?? "p"),
    latestUserMessageAt: at,
    lineage: {
      rootThreadId: ThreadId.make(spec.root ?? spec.id),
      parentThreadId: spec.parent === undefined ? null : ThreadId.make(spec.parent),
      relationshipToParent:
        spec.kind === undefined ? null : spec.kind === "subagent" ? "subagent" : "fork",
      ...(spec.kind === "side-chat" ? { sideChat: true } : {}),
    },
    hasPendingUserInput: spec.state === "input",
    ...(spec.state === "failed" ? { runtime: runtime("failed") } : {}),
    ...(spec.state === "running" ? { runtime: runtime("running") } : {}),
    ...(spec.state === "woke"
      ? { snoozedAt: "2025-12-31T00:00:00.000Z", snoozedUntil: at, lastVisitedAt: null }
      : {}),
    ...(spec.state === "snoozed"
      ? { snoozedAt: since, snoozedUntil: "2026-01-02T00:00:00.000Z" }
      : {}),
    ...(spec.state === "summarizing"
      ? { forkCompaction: { status: "running" as const, startedAt: at } }
      : {}),
    ...(spec.state === "unread"
      ? {
          runtime: runtime("completed"),
          lastVisitedAt: "2025-12-31T00:00:00.000Z",
          latestRun: run("completed", at),
        }
      : {}),
    ...(spec.failedAt === undefined ? {} : { latestRun: run("failed", atHour(spec.failedAt)) }),
    settledOverride: spec.override ?? null,
    unsettledAt: spec.override === "active" ? atHour(spec.unsettled ?? 12) : null,
    treeParent: (spec.moved as ThreadTreeParent | undefined) ?? null,
    treeMovedAt: spec.movedAt === undefined ? null : atHour(spec.movedAt),
    ...(spec.branch && spec.override === "settled"
      ? { settledAt: since, settledBranch: true }
      : spec.branch
        ? { snoozedBranch: true }
        : {}),
    ...spec.overrides,
  });
  return {
    ...shell,
    createdAt: spec.created === undefined ? "2025-12-01T00:00:00.000Z" : atHour(spec.created),
    source: {
      ...shell.source,
      creationSource: spec.native ? "provider" : spec.kind === "subagent" ? "mcp" : "web",
      ...(spec.live ? { activityRunStatus: "running" as const } : {}),
    },
  };
}

const groups = [
  {
    projectKey: "p",
    memberProjectRefs: [
      { environmentId: local, projectId: ProjectId.make("p") },
      { environmentId: remote, projectId: ProjectId.make("p-remote") },
    ],
  },
  {
    projectKey: "q",
    memberProjectRefs: [{ environmentId: local, projectId: ProjectId.make("q") }],
  },
  {
    projectKey: "scratch",
    isScratch: true as const,
    memberProjectRefs: [{ environmentId: local, projectId: ProjectId.make("scratch") }],
  },
];

/** Renders a section as its project names and indented thread ids; context is in parentheses. */
function outline(
  projects: ReadonlyArray<SidebarTreeProject<(typeof groups)[number], Thread>>,
): string[] {
  return projects.flatMap(({ group, rows }) => [
    group?.projectKey ?? "unknown",
    ...rows.map((row) => {
      const indent = "  ".repeat(row.depth + 1);
      if (row.type === "more") return `${indent}+${row.count}`;
      return row.isContext ? `${indent}(${row.thread.id})` : `${indent}${row.thread.id}`;
    }),
  ]);
}

const keyFor = (id: string, environmentId = local) =>
  scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make(id)));

type BuildInput = {
  readonly active?: readonly Spec[];
  readonly working?: readonly Spec[];
  readonly settled?: readonly Spec[];
  /** Settled threads that the shelf does not show yet. */
  readonly settledUnshown?: readonly Spec[];
  readonly pinned?: readonly Spec[];
  readonly snoozed?: readonly Spec[];
  readonly members?: readonly Spec[];
  readonly elsewhere?: readonly Spec[];
  readonly delegatedUnderParent?: ReadonlySet<string>;
  readonly agentEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly settledAgentCounts?: Readonly<Record<string, number>>;
  readonly expanded?: readonly string[];
  readonly open?: string;
};

function build(input: BuildInput) {
  const active = (input.active ?? []).map(thread);
  const working = (input.working ?? []).map(thread);
  const settled = (input.settled ?? []).map(thread);
  const settledUnshown = (input.settledUnshown ?? []).map(thread);
  const pinned = (input.pinned ?? []).map(thread);
  const snoozed = (input.snoozed ?? []).map(thread);
  const members = (input.members ?? []).map(thread);
  const places = new Map<string, SidebarTreePlace>();
  for (const [threads, place] of [
    [active, "active"],
    [working, "working"],
    [settled, "settled"],
    [settledUnshown, "settled"],
    [pinned, "pinned"],
    [snoozed, "snoozed"],
  ] as const) {
    for (const { environmentId, id } of threads) places.set(keyFor(id, environmentId), place);
  }
  return buildSidebarTree({
    places,
    shownSettled: new Set(settled.map(({ environmentId, id }) => keyFor(id, environmentId))),
    openThreadKey: input.open === undefined ? null : keyFor(input.open),
    scopedProjectKeys: null,
    threads: [
      ...active,
      ...working,
      ...settled,
      ...settledUnshown,
      ...pinned,
      ...snoozed,
      ...members,
      ...(input.elsewhere ?? []).map(thread),
    ],
    groups,
    delegatedUnderParent: input.delegatedUnderParent ?? none,
    agentEnvironmentIds: input.agentEnvironmentIds ?? new Set([local, remote]),
    workingShelfEnabled: true,
    settledAgentCounts: new Map(
      Object.entries(input.settledAgentCounts ?? {}).map(([id, count]) => [keyFor(id), count]),
    ),
    settledAgentLimit: 2,
    expandedParents: new Set((input.expanded ?? []).map((id) => keyFor(id))),
    localLastVisitedAtById: {},
    now: atHour(23),
  });
}

describe("buildSidebarTree", () => {
  const root = { id: "root", at: 1 };
  const fork = (id: string, parent: string, at: number, rest: Partial<Spec> = {}): Spec => ({
    id,
    root: "root",
    parent,
    kind: "fork",
    at,
    ...rest,
  });
  const child = (
    id: string,
    parent: string,
    kind: "subagent" | "side-chat",
    at = 0,
    rest: Partial<Spec> = {},
  ): Spec => ({ id, root: "root", parent, kind, at, ...rest });
  const settledBranch = { override: "settled", branch: true } as const;
  const snoozedBranch = { state: "snoozed", branch: true } as const;

  it.each<{
    readonly name: string;
    readonly input: BuildInput;
    readonly active?: readonly string[];
    readonly working?: readonly string[];
    readonly settled?: readonly string[];
  }>([
    {
      name: "hangs every thread under the one it came from, at its own depth",
      input: {
        active: [
          root,
          fork("a", "root", 5),
          fork("b", "a", 4),
          fork("c", "b", 3),
          fork("d", "c", 2),
        ],
        members: [
          child("agent", "d", "subagent"),
          child("nested", "agent", "subagent"),
          child("chat", "root", "side-chat"),
        ],
      },
      active: [
        "p",
        "  root",
        "    a",
        "      b",
        "        c",
        "          d",
        "            agent",
        "              nested",
        "    chat",
      ],
    },
    {
      name: "moves an outdented thread and its branch one or more levels left, after what it came out of",
      input: {
        active: [
          { id: "newer", at: 9 },
          root,
          fork("a", "root", 3),
          fork("b", "a", 5, { moved: "root" }),
          fork("c", "a", 4, { moved: "top-level" }),
          fork("under-c", "c", 2),
          fork("z", "root", 4),
        ],
      },
      active: ["p", "  newer", "  root", "    a", "    b", "    z", "  c", "    under-c"],
    },
    {
      name: "keeps a thread that was moved in or into a put-away branch, with what hangs under it",
      input: {
        active: [
          fork("kept", "root", 3, { override: "active", moved: "t" }),
          fork("t", "kept", 2, { moved: "root", movedAt: 11 }),
          fork("of-t", "t", 2),
          fork("moved-before", "kept", 1, { moved: "root", movedAt: 9 }),
        ],
        settled: [{ ...root, ...settledBranch }],
      },
      active: ["p", "  (root)", "    t", "      kept", "      of-t"],
      settled: ["p", "  root", "    moved-before"],
    },
    {
      name: "puts promoted-over threads first, the last one passed leading, whatever is urgent",
      input: {
        active: [
          { ...root, moved: "t", created: 1 },
          fork("a", "root", 1, { moved: "t", created: 2 }),
          fork("t", "a", 2, { moved: "top-level", created: 3 }),
          fork("of-t", "t", 9, { state: "input" }),
          fork("of-a", "a", 8),
          // Outdented from under the passed ones since.
          fork("out", "a", 7, { moved: "t" }),
          fork("out-of-root", "root", 7, { moved: "t", state: "input" }),
          fork("beside", "root", 6, { moved: "top-level" }),
          { id: "other", at: 5 },
        ],
      },
      active: [
        "p",
        "  t",
        "    root",
        "    a",
        "      of-a",
        "    out-of-root",
        "    out",
        "    of-t",
        "  beside",
        "  other",
      ],
    },
    {
      name: "puts a promoted-over thread first under one it has no lineage with",
      input: {
        active: [
          root,
          fork("p", "root", 1, { moved: "t" }),
          fork("t", "q", 1, { moved: "root" }),
          fork("q", "root", 1, { moved: "top-level" }),
          fork("of-t", "t", 9, { state: "input" }),
        ],
      },
      active: ["p", "  root", "    t", "      p", "      of-t", "  q"],
    },
    {
      name: "puts an outdented promoted-over thread beside the one that passed it",
      input: {
        active: [
          { ...root, moved: "t" },
          fork("a", "root", 9, { moved: "top-level", created: 1 }),
          fork("t", "a", 2, { moved: "top-level", created: 2 }),
        ],
      },
      active: ["p", "  t", "    root", "  a"],
    },
    {
      name: "returns what hung under a gone thread to its place by lineage",
      input: {
        active: [
          { ...root, moved: "gone" },
          fork("a", "root", 2, { moved: "archived" }),
          fork("b", "a", 1, { moved: "not-known" }),
        ],
        elsewhere: [
          fork("archived", "b", 1, { moved: "top-level", overrides: { archivedAt: atHour(1) } }),
        ],
      },
      active: ["p", "  root", "    a", "      b"],
    },
    {
      name: "shows every thread of a loop of moved ones, opened at the oldest",
      input: {
        active: [
          { ...root, moved: "b", created: 1 },
          fork("a", "root", 1, { created: 2 }),
          fork("b", "a", 1, { created: 3 }),
          fork("c", "b", 1, { created: 4, moved: "d" }),
          fork("d", "c", 1, { created: 5 }),
        ],
      },
      active: ["p", "  root", "    a", "      b", "  c", "    d"],
    },
    {
      name: "brings a promoted thread back from its parent's settled branch, and lets it keep that one",
      input: {
        active: [
          fork("t", "root", 1, { moved: "top-level" }),
          fork("of-t", "t", 1),
          fork("of-root", "root", 1),
        ],
        settled: [{ ...root, ...settledBranch, moved: "t" }],
      },
      active: ["p", "  t", "    of-t"],
      settled: ["p", "  (t)", "    root", "      of-root"],
    },
    {
      name: "keeps several outdented threads in sibling order, and chains of them",
      input: {
        active: [
          root,
          fork("old", "root", 2, { moved: "top-level" }),
          fork("new", "root", 5, { moved: "top-level" }),
          fork("of-new", "new", 1, { moved: "top-level" }),
          { id: "other", at: 4 },
        ],
      },
      active: ["p", "  root", "  new", "  of-new", "  old", "  other"],
    },
    {
      name: "raises a thread with what was outdented from it",
      input: {
        active: [
          { id: "other", at: 9 },
          root,
          fork("asks", "root", 2, { moved: "top-level", state: "input" }),
        ],
      },
      active: ["p", "  root", "  asks", "  other"],
    },
    {
      name: "holds the places of parents that are working, pinned, snoozed or settled by themselves",
      input: {
        active: [
          fork("f1", "busy", 4),
          fork("f2", "top", 3),
          fork("f3", "asleep", 2),
          fork("f4", "done", 1),
        ],
        working: [{ id: "busy", state: "running", live: true }],
        pinned: [{ id: "top" }, { id: "quiet" }],
        snoozed: [{ id: "asleep", state: "snoozed" }],
        settled: [{ id: "done", override: "settled" }],
      },
      active: [
        "p",
        "  (busy)",
        "    f1",
        "  (top)",
        "    f2",
        "  (asleep)",
        "    f3",
        "  (done)",
        "    f4",
      ],
      working: ["p", "  busy"],
      settled: ["p", "  done"],
    },
    {
      name: "shows a ghost for every ancestor up to the top level, in each section",
      input: {
        active: [root, fork("c", "b", 1)],
        working: [fork("busy", "c", 1, { state: "running", live: true })],
        settled: [
          fork("a", "root", 1, { override: "settled" }),
          fork("b", "a", 1, { override: "settled" }),
        ],
      },
      active: ["p", "  root", "    (a)", "      (b)", "        c"],
      working: ["p", "  (root)", "    (a)", "      (b)", "        (c)", "          busy"],
      settled: ["p", "  (root)", "    a", "      b"],
    },
    {
      name: "takes the branch along with a settle, except what runs, needs the user or came after",
      input: {
        active: [
          fork("along", "root", 9),
          fork("deep", "along", 8, { state: "unread" }),
          fork("asks", "along", 7, { state: "input" }),
          fork("failed", "root", 6, { state: "failed" }),
          fork("woke", "root", 11, { state: "woke" }),
          fork("woke-before", "root", 5, { state: "woke" }),
          fork("failed-before", "root", 5, { state: "failed", failedAt: 5 }),
          fork("kept-before", "root", 5, { override: "active", unsettled: 5 }),
          fork("result", "root", 12, { state: "unread" }),
          fork("made-later", "root", 4, { created: 11 }),
          fork("kept", "root", 3, { override: "active" }),
          fork("under-kept", "kept", 2),
          fork("out", "root", 1, { moved: "top-level" }),
        ],
        working: [fork("busy", "along", 2, { state: "running", live: true })],
        settled: [{ ...root, ...settledBranch }],
        members: [
          child("delegate", "along", "subagent", 4),
          child("live", "root", "subagent", 3, { live: true }),
          child("asking", "root", "subagent", 2, { live: true, state: "input" }),
          child("native-failed", "root", "subagent", 1, { native: true, state: "failed" }),
          child("chat", "root", "side-chat", 1),
        ],
      },
      active: [
        "p",
        "  (root)",
        "    (along)",
        "      asks",
        "    asking",
        "    failed",
        "    native-failed",
        "    result",
        "    woke",
        "    made-later",
        "    kept",
        "      under-kept",
        "  out",
      ],
      working: ["p", "  (root)", "    (along)", "      busy", "    live"],
      settled: [
        "p",
        "  root",
        "    along",
        "      deep",
        "      delegate",
        "    failed-before",
        "    kept-before",
        "    woke-before",
        "    chat",
      ],
    },
    {
      name: "takes nothing along with a settle that was not for the branch",
      input: {
        active: [fork("fork", "root", 5)],
        settled: [{ ...root, override: "settled" }],
        members: [
          child("delegate", "root", "subagent", 4),
          child("native", "root", "subagent", 2, { native: true }),
          child("chat", "root", "side-chat", 3),
        ],
      },
      active: ["p", "  (root)", "    fork", "    delegate", "    chat"],
      settled: ["p", "  root", "    native"],
    },
    {
      name: "hides a snoozed branch, except what runs, needs the user or came after",
      input: {
        active: [
          fork("along", "root", 5),
          fork("asks", "along", 4, { state: "input" }),
          fork("kept", "root", 3, { override: "active" }),
        ],
        working: [fork("busy", "root", 2, { state: "running", live: true })],
        settled: [fork("done", "root", 1, { override: "settled" })],
        snoozed: [{ ...root, ...snoozedBranch }],
        members: [
          child("delegate", "root", "subagent"),
          child("native", "root", "subagent", 0, { native: true }),
          child("chat", "root", "side-chat"),
          child("live", "along", "subagent", 0, { live: true }),
        ],
      },
      active: ["p", "  (root)", "    (along)", "      asks", "    kept"],
      working: ["p", "  (root)", "    busy", "    (along)", "      live"],
      settled: ["p", "  (root)", "    done"],
    },
    {
      name: "brings a snoozed branch back when it wakes",
      input: {
        active: [
          { ...root, state: "woke", overrides: { snoozedBranch: true } },
          fork("along", "root", 5),
        ],
      },
      active: ["p", "  root", "    along"],
    },
    {
      name: "lets the nearest settled or snoozed branch decide",
      input: {
        active: [fork("hidden", "asleep", 4), fork("settled", "done", 3)],
        settled: [{ ...root, ...settledBranch }, fork("done", "nap", 1, settledBranch)],
        snoozed: [fork("asleep", "root", 2, snoozedBranch), fork("nap", "root", 2, snoozedBranch)],
      },
      settled: ["p", "  root", "    (nap)", "      done", "        settled"],
    },
    {
      name: "keeps a pinned or snoozed thread where it is in a settled branch",
      input: {
        active: [fork("under", "top", 1)],
        pinned: [fork("top", "root", 2)],
        snoozed: [fork("asleep", "root", 2, { state: "snoozed" })],
        settled: [{ ...root, ...settledBranch }],
      },
      settled: ["p", "  root", "    (top)", "      under"],
    },
    {
      name: "places agents and side chats by themselves",
      input: {
        working: [{ ...root, state: "running", live: true }],
        members: [
          child("delegate", "root", "subagent", 6),
          child("native", "root", "subagent", 5, { native: true }),
          child("live", "root", "subagent", 4, { native: true, live: true }),
          child("asking", "root", "subagent", 3, { native: true, live: true, state: "input" }),
          child("settled", "root", "subagent", 2, { override: "settled" }),
          child("chat", "root", "side-chat", 1),
          child("chatting", "root", "side-chat", 0, { state: "running", live: true }),
        ],
      },
      active: ["p", "  (root)", "    asking", "    delegate", "    chat"],
      working: ["p", "  root", "    chatting", "    live"],
      settled: ["p", "  (root)", "    native", "    settled"],
    },
    {
      name: "puts a thread whose parent is gone under the nearest ancestor left",
      input: {
        active: [
          root,
          fork("a", "root", 4),
          fork("by-archived", "archived", 3),
          fork("by-unknown", "unknown", 2),
          fork("moved", "a", 1, { moved: "archived" }),
          { id: "alone", root: "lost", parent: "lost", kind: "fork" },
        ],
        members: [child("agent", "unknown", "subagent")],
        elsewhere: [fork("archived", "a", 1, { overrides: { archivedAt: atHour(1) } })],
      },
      active: [
        "p",
        "  root",
        "    a",
        "      by-archived",
        "      moved",
        "    by-unknown",
        "    agent",
        "  alone",
      ],
    },
    {
      name: "shows what is left of an archived thread's agents and side chats only while live",
      input: {
        members: [
          child("idle", "lost", "subagent", 1, { root: "lost" }),
          child("chat", "lost", "side-chat", 1, { root: "lost" }),
          child("live", "lost", "subagent", 1, { root: "lost", live: true }),
        ],
      },
      working: ["p", "  live"],
    },
    {
      name: "waits with what a settled thread takes along until the shelf shows that thread",
      input: {
        settledUnshown: [{ ...root, ...settledBranch }],
        active: [
          fork("along", "root", 5),
          fork("open", "root", 4),
          fork("asks", "root", 3, { state: "input" }),
        ],
        members: [
          child("agent", "along", "subagent"),
          child("native", "asks", "subagent", 0, { native: true }),
          child("kept", "root", "subagent", 0, { override: "active" }),
        ],
        open: "open",
      },
      active: ["p", "  (root)", "    asks", "    kept"],
      settled: ["p", "  (root)", "    open"],
    },
    {
      name: "keeps a settled side chat's own row, and its agents under it",
      input: {
        active: [root],
        settled: [child("chat", "root", "side-chat", 1, settledBranch)],
        members: [child("agent", "chat", "subagent")],
      },
      active: ["p", "  root"],
      settled: ["p", "  (root)", "    chat", "      agent"],
    },
    {
      name: "limits each parent's settled agents, newest first, and counts the rest",
      input: {
        settled: [
          { ...root, ...settledBranch },
          { id: "other", ...settledBranch, since: 9 },
        ],
        members: [1, 2, 3].flatMap((at) => [
          child(`r${at}`, "root", "subagent", at),
          { ...child(`o${at}`, "other", "subagent", at), root: "other" },
        ]),
        settledAgentCounts: { root: 10 },
        expanded: ["other"],
      },
      settled: [
        "p",
        "  root",
        "    r3",
        "    r2",
        "    +8",
        "  other",
        "    o3",
        "    o2",
        "    o1",
      ],
    },
    {
      name: "never hides a fork or side chat among its parent's older agents",
      input: {
        active: [{ id: "fork", root: "root", parent: "agent-1", kind: "fork", at: 1 }],
        settled: [{ ...root, ...settledBranch }],
        members: [1, 2, 3, 4].map((hour) => child(`agent-${hour}`, "root", "subagent", hour)),
      },
      settled: ["p", "  root", "    agent-4", "    agent-3", "    agent-1", "      fork", "    +1"],
    },
    {
      name: "orders Settled by settle time, whatever the state",
      input: {
        settled: [
          { id: "old", at: 1, override: "settled", state: "failed" },
          { id: "new", at: 2, override: "settled" },
          { id: "q-newest", at: 3, project: "q", override: "settled" },
        ],
      },
      settled: ["q", "  q-newest", "p", "  new", "  old"],
    },
    {
      name: "shows only live agents, under ghosts of idle ones, where finished agents are not served",
      input: {
        active: [root],
        members: [
          child("idle", "root", "subagent"),
          child("under-idle", "idle", "subagent", 2, { live: true, state: "input" }),
          child("native", "root", "subagent", 0, { native: true }),
        ],
        agentEnvironmentIds: new Set(),
      },
      active: ["p", "  root", "    (idle)", "      under-idle"],
    },
    {
      name: "leaves out what is not in scope",
      input: {
        active: [root],
        members: [
          child("agent", "root", "subagent"),
          { ...child("other", "elsewhere", "subagent", 0, { live: true }), root: "elsewhere" },
        ],
        elsewhere: [{ id: "elsewhere", project: "q" }],
      },
      active: ["p", "  root", "    agent"],
    },
    {
      name: "shows every thread of a lineage cycle",
      input: {
        active: [root, fork("a", "b", 5), fork("b", "a", 4)],
        members: [child("x", "y", "subagent"), child("y", "x", "subagent", 0, { live: true })],
      },
      active: ["p", "  a", "    b", "  root"],
      working: ["p", "  (x)", "    y"],
    },
    {
      name: "shows every thread of a lineage cycle moved to the top level",
      input: {
        active: [
          fork("a", "b", 5, { moved: "top-level" }),
          fork("b", "a", 4, { moved: "top-level" }),
        ],
      },
      active: ["p", "  b", "  a"],
    },
    {
      name: "shows what an agent's snooze took, since Snoozed has no row to wake it from",
      input: {
        active: [root, fork("of-agent", "agent", 1)],
        members: [child("agent", "root", "subagent", 0, snoozedBranch)],
      },
      active: ["p", "  root", "    agent", "      of-agent"],
    },
    {
      name: "orders siblings and projects by their branch's most urgent thread, then recency",
      input: {
        active: [
          { id: "idle-new", at: 20 },
          { id: "idle-old", at: 3 },
          { id: "asked", at: 1, project: "q" },
          root,
          fork("quiet", "root", 9),
          fork("holds-failed", "root", 2),
          fork("failed", "holds-failed", 2, { state: "failed" }),
        ],
        members: [
          {
            id: "asking",
            root: "asked",
            parent: "asked",
            kind: "subagent",
            state: "input",
            project: "q",
          },
        ],
      },
      active: [
        "q",
        "  asked",
        "    asking",
        "p",
        "  root",
        "    holds-failed",
        "      failed",
        "    quiet",
        "  idle-new",
        "  idle-old",
      ],
    },
    {
      name: "ranks needing the user, failed, unread, working, then idle",
      input: {
        active: [
          { id: "idle", at: 9 },
          { id: "running", at: 8, state: "running" },
          { id: "unread", at: 3, state: "unread" },
          { id: "failed", at: 2, state: "failed" },
          { id: "input", at: 1, state: "input" },
        ],
      },
      active: ["p", "  input", "  failed", "  unread", "  running", "  idle"],
    },
    {
      name: "keeps No project last, then threads with no known project",
      input: {
        active: [
          { id: "unknown", project: "missing", state: "input" },
          { id: "scratch", project: "scratch", state: "input" },
          { id: "quiet" },
        ],
      },
      active: ["p", "  quiet", "scratch", "  scratch", "unknown", "  unknown"],
    },
    {
      name: "merges a logical project across environments but not their threads",
      input: {
        active: [
          { id: "same", at: 1 },
          {
            id: "other",
            root: "same",
            parent: "same",
            kind: "fork",
            at: 2,
            project: "p-remote",
            environmentId: remote,
          },
        ],
      },
      active: ["p", "  other", "  same"],
    },
    {
      name: "shows a task delegated to a linked environment under the thread that delegated it",
      input: {
        active: [root],
        members: [
          {
            id: "task",
            environmentId: remote,
            project: "p-remote",
            overrides: {
              delegatedFrom: {
                environmentId: local,
                threadId: ThreadId.make("root"),
                title: "Root",
              },
            },
          },
        ],
        delegatedUnderParent: new Set([
          threadKey({ environmentId: remote, threadId: ThreadId.make("task") }),
        ]),
      },
      active: ["p", "  root", "    task"],
    },
  ])("$name", ({ input, active = [], working = [], settled = [] }) => {
    const tree = build(input);
    expect({
      active: outline(tree.active),
      working: outline(tree.working),
      settled: outline(tree.settled),
    }).toEqual({ active, working, settled });
  });
});

describe("buildSidebarTree gives every thread its one row", () => {
  type Place = "active" | "working" | "settled" | "settledUnshown" | "pinned" | "snoozed";
  interface State {
    readonly place: Place;
    readonly rest: Partial<Spec>;
    /** Hour of its latest news, or of its un-settling; a branch put away later takes it along. */
    readonly newsAt?: number;
    readonly takes?: "settled" | "snoozed";
  }
  const forkStates: Readonly<Record<string, State>> = {
    idle: { place: "active", rest: {} },
    unread: { place: "active", rest: { state: "unread", at: 5 }, newsAt: 5 },
    "unread since": { place: "active", rest: { state: "unread", at: 12 }, newsAt: 12 },
    "created since": { place: "active", rest: { created: 12 }, newsAt: 12 },
    asks: { place: "active", rest: { state: "input" }, newsAt: Infinity },
    "failed, time unknown": { place: "active", rest: { state: "failed" }, newsAt: Infinity },
    "failed before": { place: "active", rest: { state: "failed", failedAt: 5 }, newsAt: 5 },
    "failed since": { place: "active", rest: { state: "failed", failedAt: 12 }, newsAt: 12 },
    "woke before": { place: "active", rest: { state: "woke", at: 5 }, newsAt: 5 },
    "woke since": { place: "active", rest: { state: "woke", at: 12 }, newsAt: 12 },
    "woken by hand since": {
      place: "active",
      rest: { overrides: { lastSnoozeWakeAt: atHour(12) } },
      newsAt: 12,
    },
    summarizing: { place: "active", rest: { state: "summarizing" }, newsAt: Infinity },
    "kept open": { place: "active", rest: { override: "active" }, newsAt: 12 },
    "kept open before": {
      place: "active",
      rest: { override: "active", unsettled: 5 },
      newsAt: 5,
    },
    working: { place: "working", rest: { state: "running", live: true }, newsAt: Infinity },
    settled: { place: "settled", rest: { override: "settled" } },
    pinned: { place: "pinned", rest: { overrides: { pinnedAt: atHour(1) } } },
    snoozed: { place: "snoozed", rest: { state: "snoozed" } },
  };
  const ancestorStates: Readonly<Record<string, State | null>> = {
    idle: forkStates.idle!,
    asks: forkStates.asks!,
    working: forkStates.working!,
    "kept open": forkStates["kept open"]!,
    "kept open before": forkStates["kept open before"]!,
    pinned: forkStates.pinned!,
    settled: forkStates.settled!,
    snoozed: forkStates.snoozed!,
    "settled branch": {
      place: "settled",
      rest: { override: "settled", branch: true },
      takes: "settled",
    },
    "settled branch beyond the shelf": {
      place: "settledUnshown",
      rest: { override: "settled", branch: true },
      takes: "settled",
    },
    "snoozed branch": {
      place: "snoozed",
      rest: { state: "snoozed", branch: true },
      takes: "snoozed",
    },
    "branch settled later": {
      place: "settled",
      rest: { override: "settled", branch: true, since: 14 },
      takes: "settled",
    },
    archived: null,
    "not known": null,
  };
  const memberStates: Readonly<Record<string, State>> = {
    "delegate, idle": { place: "active", rest: { kind: "subagent" } },
    "delegate, unread since": {
      place: "active",
      rest: { kind: "subagent", state: "unread", at: 12 },
    },
    "delegate, failed since": {
      place: "active",
      rest: { kind: "subagent", state: "failed", failedAt: 12 },
      newsAt: 12,
    },
    "delegate, failed before": {
      place: "active",
      rest: { kind: "subagent", state: "failed", failedAt: 5 },
    },
    "delegate, kept open": {
      place: "active",
      rest: { kind: "subagent", override: "active" },
      newsAt: 12,
    },
    "delegate, settled": { place: "settled", rest: { kind: "subagent", override: "settled" } },
    "delegate, live": {
      place: "working",
      rest: { kind: "subagent", live: true },
      newsAt: Infinity,
    },
    "native, idle": { place: "settled", rest: { kind: "subagent", native: true } },
    "native, kept open": {
      place: "active",
      rest: { kind: "subagent", native: true, override: "active" },
      newsAt: 12,
    },
    "native, asks": {
      place: "active",
      rest: { kind: "subagent", native: true, live: true, state: "input" },
      newsAt: Infinity,
    },
    "side chat, idle": { place: "active", rest: { kind: "side-chat" } },
    "side chat, unread since": {
      place: "active",
      rest: { kind: "side-chat", state: "unread", at: 12 },
      newsAt: 12,
    },
    "side chat, live": {
      place: "working",
      rest: { kind: "side-chat", state: "running", live: true },
      newsAt: Infinity,
    },
  };
  const positions = [undefined, "root", "top-level"] as const;

  interface Case {
    readonly own: State;
    readonly parent: string;
    readonly root: string;
    readonly moved: (typeof positions)[number];
    readonly parentMoved: boolean;
    readonly isFork: boolean;
  }

  /** The thread's tree ancestors, nearest first. */
  function ancestorsOf({ parent, moved, parentMoved }: Case): ReadonlyArray<"parent" | "root"> {
    if (moved === "top-level") return [];
    if (moved === "root" || ancestorStates[parent] === null) return ["root"];
    return parentMoved ? ["parent"] : ["parent", "root"];
  }

  function expectedSection(test: Case): "active" | "working" | "settled" | null {
    const { own } = test;
    if (own.place === "pinned" || own.place === "snoozed") return null;
    const ancestors = ancestorsOf(test).map((id) => ancestorStates[test[id]]!);
    let newestAt = own.newsAt ?? 0;
    let top: State | undefined;
    for (const state of ancestors) {
      if (state.takes !== undefined && newestAt <= (state.rest.since ?? 10)) {
        top = state;
        break;
      }
      if (state.rest.override === "active") newestAt = Math.max(newestAt, state.newsAt!);
    }
    const place = own.place === "settledUnshown" ? "settled" : own.place;
    const settlesItself = own.rest.override === "settled";
    const section =
      top === undefined || settlesItself ? place : top.takes === "settled" ? "settled" : null;
    if (section !== "settled" || (settlesItself && test.isFork)) return section;
    const shelfTop =
      top?.takes === "snoozed"
        ? ancestors.slice(ancestors.indexOf(top)).find(({ takes }) => takes === "settled")
        : (top ?? ancestors[0]);
    return shelfTop?.place === "settledUnshown" ? null : section;
  }

  const cases = [
    ...Object.entries(forkStates).map(([name, own]) => ({
      name: `fork, ${name}`,
      own,
      isFork: true,
    })),
    ...Object.entries(memberStates).map(([name, own]) => ({ name, own, isFork: false })),
  ].flatMap(({ name, own, isFork }) =>
    Object.keys(ancestorStates).map((parent) => ({ name, own, isFork, parent })),
  );

  it.each(cases)("$name, parent $parent", ({ own, isFork, parent }) => {
    for (const root of Object.keys(ancestorStates).filter((name) => ancestorStates[name])) {
      for (const moved of isFork ? positions : [undefined]) {
        for (const parentMoved of [false, true]) {
          const test: Case = { own, parent, root, moved, parentMoved, isFork };
          const input: Partial<Record<Place | "members" | "elsewhere", Spec[]>> = {};
          const add = (place: Place | "members" | "elsewhere", spec: Spec) =>
            (input[place] ??= []).push(spec);
          add(ancestorStates[root]!.place, { id: "root", ...ancestorStates[root]!.rest });
          const parentState = ancestorStates[parent];
          const parentSpec: Spec = {
            id: "parent",
            root: "root",
            parent: "root",
            kind: "fork",
            ...(parentMoved && { moved: "top-level" }),
            ...parentState?.rest,
          };
          if (parentState) add(parentState.place, parentSpec);
          else if (parent === "archived") {
            add("elsewhere", { ...parentSpec, overrides: { archivedAt: atHour(1) } });
          }
          add(isFork ? own.place : "members", {
            id: "thread",
            root: "root",
            parent: "parent",
            kind: "fork",
            at: 1,
            ...(moved && { moved }),
            ...own.rest,
          });
          const tree = build(input);
          const label = JSON.stringify({ root, moved, parentMoved });

          const shownIn = (["active", "working", "settled"] as const).filter((section) =>
            tree[section].some(({ rows }) =>
              rows.some(
                (row) => row.type === "thread" && !row.isContext && row.thread.id === "thread",
              ),
            ),
          );
          const expected = expectedSection(test);
          expect(shownIn, label).toEqual(expected === null ? [] : [expected]);

          for (const section of ["active", "working", "settled"] as const) {
            const rows = tree[section].flatMap((project) =>
              project.rows.flatMap((row) => (row.type === "thread" ? [row] : [])),
            );
            expect(new Set(rows.map(({ key }) => key)).size, label).toBe(rows.length);
            const byId = new Map(
              rows.map((row) => [
                row.isContext ? sidebarTreeContextId(section, row.key) : row.key,
                row,
              ]),
            );
            const chain: string[] = [];
            let row = rows.find(({ thread: { id } }) => id === "thread");
            if (row === undefined) continue;
            expect(row.depth, label).toBe(ancestorsOf(test).length);
            while (row.parentKey !== null) {
              row = byId.get(row.parentKey)!;
              chain.push(row.thread.id);
            }
            expect(chain, label).toEqual(ancestorsOf(test));
          }
        }
      }
    }
  });
});

describe("resolveSidebarTreeActions", () => {
  const id = ThreadId.make;
  const specs = (moves: Readonly<Record<string, string>>): ReadonlyArray<Spec> => [
    { id: "root", ...(moves.root && { moved: moves.root }) },
    ...["a", "b", "c"].map((name, index): Spec => ({
      id: name,
      root: "root",
      parent: ["root", "a", "b"][index]!,
      kind: "fork",
      ...(moves[name] && { moved: moves[name] }),
    })),
    { id: "b2", root: "root", parent: "b", kind: "fork", ...(moves.b2 && { moved: moves.b2 }) },
    { id: "agent", root: "root", parent: "a", kind: "subagent" },
    { id: "of-agent", root: "root", parent: "agent", kind: "fork" },
    { id: "chat", root: "root", parent: "a", kind: "side-chat" },
    { id: "asleep", root: "root", parent: "a", kind: "fork", state: "snoozed" },
    { id: "done", root: "root", parent: "a", kind: "fork", override: "settled" },
    { id: "alone", root: "gone", parent: "gone", kind: "fork" },
  ];

  it.each<{
    readonly of: string;
    readonly moves?: Readonly<Record<string, string>>;
    readonly without?: string;
    readonly expected: Omit<SidebarTreeActions, "promote">;
    /** The thread that Promote is offered over. */
    readonly over?: string;
  }>([
    { of: "c", expected: { outdent: id("a") }, over: "b" },
    { of: "c", moves: { c: "a" }, expected: { outdent: id("root"), indent: null }, over: "a" },
    {
      of: "c",
      moves: { c: "root" },
      expected: { outdent: "top-level", indent: id("a") },
      over: "root",
    },
    { of: "c", moves: { c: "top-level" }, expected: { indent: id("root") } },
    { of: "a", expected: { outdent: "top-level" }, over: "root" },
    { of: "a", moves: { a: "top-level" }, expected: { indent: null } },
    // The way back follows the outline, not only the lineage.
    { of: "c", moves: { c: "top-level", b: "top-level" }, expected: { indent: null } },
    { of: "c", moves: { b: "top-level" }, expected: { outdent: "top-level" }, over: "b" },
    // Its parent went elsewhere since.
    {
      of: "c",
      moves: { c: "a", b: "top-level" },
      expected: { outdent: id("root"), indent: null },
      over: "a",
    },
    { of: "c", without: "b", expected: { outdent: "top-level" }, over: "root" },
    // Promoted: Indent would make a loop. Over the root, Outdent gives its default place back.
    { of: "a", moves: { a: "top-level", root: "a" }, expected: {} },
    { of: "root", moves: { a: "top-level", root: "a" }, expected: { outdent: null }, over: "a" },
    // Its origin is above it, so Indent would lead left.
    {
      of: "b",
      moves: { c: "a", b: "c" },
      expected: { outdent: null },
      over: "c",
    },
    // Indent goes under what it comes from, not under what took that one's place.
    {
      of: "b2",
      moves: { c: "a", b: "c", b2: "a" },
      expected: { outdent: id("root"), indent: null },
      over: "a",
    },
    // Half of a promote: the parent's end has come, the thread's has not.
    { of: "root", moves: { root: "a" }, expected: {} },
    { of: "a", moves: { root: "a" }, expected: { outdent: "top-level" }, over: "root" },
    { of: "root", expected: {} },
    { of: "agent", expected: {} },
    { of: "chat", expected: {} },
    { of: "of-agent", expected: { outdent: id("a") } },
    { of: "asleep", expected: { outdent: id("root") } },
    { of: "done", expected: { outdent: id("root") } },
    { of: "alone", expected: {} },
    { of: "alone", moves: { alone: "top-level" }, expected: {} },
  ])("$of with moves $moves", ({ of, moves = {}, without, expected, over }) => {
    const threads = specs(moves)
      .filter((spec) => spec.id !== without)
      .map(thread);
    const find = ({ threadId }: { readonly threadId: ThreadId }) =>
      threads.find((candidate) => candidate.id === threadId);
    const { promote, ...positions } = resolveSidebarTreeActions(
      find({ threadId: id(of) })!,
      find,
      none,
      new Date(atHour(23)),
    );
    expect(positions).toEqual(expected);
    expect(promote?.parentThreadId).toBe(over && id(over));
  });
});

describe("moves in the threads tree", () => {
  /** Mulberry32, so a failing seed repeats. */
  const randomOf = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it.each(Array.from({ length: 150 }, (_, seed) => seed))("hold for seed %i", (seed) => {
    const random = randomOf(seed);
    const pick = <T>(items: ReadonlyArray<T>): T => items[Math.floor(random() * items.length)]!;
    const size = 3 + Math.floor(random() * 8);
    const specs: Spec[] = [{ id: "t0", at: 1, created: 0 }];
    for (let index = 1; index < size; index += 1) {
      const parent = pick(specs);
      const kind = random() < 0.15 ? "subagent" : "fork";
      const at = 1 + Math.floor(random() * 5);
      const created = index;
      specs.push({ id: `t${index}`, root: "t0", parent: parent.id, kind, at, created });
    }
    let threads: ReadonlyArray<Thread> = specs.map(thread);
    const forgotten: Thread[] = [];
    const find = (ref: { readonly threadId: ThreadId }) =>
      threads.find(({ id }) => id === ref.threadId);
    const change = (id: string, rest: Partial<Thread>) => {
      threads = threads.map((item) => (item.id === id ? { ...item, ...rest } : item));
    };
    const actionsOf = (item: Thread) =>
      resolveSidebarTreeActions(item, find, none, new Date(atHour(23)));
    const rowsOf = (shown: ReadonlyArray<Thread>) =>
      buildSidebarTree({
        threads: shown,
        places: new Map(
          shown
            .filter(
              (item) =>
                item.archivedAt === null && item.lineage.relationshipToParent !== "subagent",
            )
            .map((item) => [keyFor(item.id), "active" as const]),
        ),
        shownSettled: none,
        openThreadKey: null,
        scopedProjectKeys: null,
        groups,
        delegatedUnderParent: none,
        agentEnvironmentIds: new Set([local]),
        workingShelfEnabled: true,
        settledAgentCounts: new Map(),
        settledAgentLimit: 2,
        expandedParents: none,
        localLastVisitedAtById: {},
        now: atHour(23),
      }).active.flatMap(({ rows }) => rows.flatMap((row) => (row.type === "thread" ? [row] : [])));
    const ownRows = () => rowsOf(threads).filter(({ isContext }) => !isContext);
    const tree = () =>
      new Map(ownRows().map((row) => [row.thread.id as string, row.parentKey] as const));
    const serverAccepts = (item: Thread, treeParent: ThreadTreeParent | null) => {
      const server = makeThreadTree<Thread>((_near, threadId) => find({ threadId }));
      const target =
        treeParent !== null && treeParent !== "top-level" && find({ threadId: treeParent });
      return (
        (!target || server.isFrom(item, target.id) || server.isUnder(item, target)) &&
        !server.makesLoop(item, treeParent)
      );
    };
    const promote = (item: Thread) => {
      const { promote: promotion } = actionsOf(item);
      if (promotion === undefined) return null;
      change(item.id, { treeParent: promotion.treeParent });
      // A client between the two events still shows every thread.
      check();
      change(promotion.parentThreadId, { treeParent: promotion.parentTreeParent });
      return promotion;
    };
    const check = () => {
      const left = threads.filter(
        (item) =>
          item.archivedAt === null &&
          // An agent with nothing left to hang on has no row.
          (item.lineage.relationshipToParent !== "subagent" || tree().has(item.id)),
      );
      const rows = rowsOf(threads);
      expect(new Set(rows.map(({ key }) => key)).size).toBe(rows.length);
      const own = rows.filter(({ isContext }) => !isContext);
      expect(own.map(({ thread: { id } }) => id).sort()).toEqual(left.map(({ id }) => id).sort());
      // The order threads are held in does not matter.
      expect(rowsOf([...threads].reverse())).toEqual(rows);
      const byKey = new Map(
        rows.map((row) => [row.isContext ? sidebarTreeContextId("active", row.key) : row.key, row]),
      );
      for (const row of rows) {
        expect(row.depth).toBe(row.parentKey === null ? 0 : byKey.get(row.parentKey)!.depth + 1);
      }
      for (const item of left) {
        const { outdent, indent } = actionsOf(item);
        if (outdent !== undefined) expect(serverAccepts(item, outdent)).toBe(true);
        if (indent !== undefined) expect(serverAccepts(item, indent)).toBe(true);
      }
    };

    for (let step = 0; step < 25; step += 1) {
      const before = threads;
      const item = pick(threads);
      const action = pick([
        "promote",
        "promote",
        "promote",
        "outdent",
        "indent",
        "archive",
        "forget",
        "learn",
      ] as const);
      if (action === "forget") {
        if (threads.length < 3) continue;
        forgotten.push(item);
        threads = threads.filter((other) => other !== item);
      } else if (action === "learn") {
        threads = [...threads, ...forgotten.splice(0, 1)];
      } else if (action === "archive") {
        if (item.lineage.relationshipToParent === "subagent") continue;
        change(item.id, { archivedAt: item.archivedAt === null ? atHour(1) : null });
      } else if (item.archivedAt !== null) {
        continue;
      } else if (action === "promote") {
        const treeBefore = tree();
        const rowsBefore = rowsOf(threads).map(({ key }) => key);
        const promotion = promote(item);
        if (promotion === null) continue;
        const treeAfter = tree();
        const parentKey = keyFor(promotion.parentThreadId);
        const ownKey = keyFor(item.id);
        expect(treeAfter.get(item.id)).toBe(treeBefore.get(promotion.parentThreadId));
        expect(treeAfter.get(promotion.parentThreadId)).toBe(ownKey);
        for (const [id, above] of treeBefore) {
          if (keyFor(id) !== parentKey && id !== item.id) expect(treeAfter.get(id)).toBe(above);
        }
        const after = threads;
        expect(promote(find({ threadId: promotion.parentThreadId })!)).not.toBeNull();
        expect(tree()).toEqual(treeBefore);
        expect(rowsOf(threads).map(({ key }) => key)).toEqual(rowsBefore);
        const atDefault = before.filter(({ treeParent }) => treeParent === null);
        for (const { id } of atDefault) expect(find({ threadId: id })!.treeParent).toBeNull();
        threads = after;
      } else {
        const treeParent = actionsOf(item)[action];
        if (treeParent === undefined) continue;
        const depthOf = () => ownRows().find(({ thread: { id } }) => id === item.id)!.depth;
        const depth = depthOf();
        change(item.id, { treeParent });
        if (action === "outdent") expect(depthOf()).toBe(depth - 1);
      }
      check();
    }
  });
});

describe("resolveSidebarTreeRowKey", () => {
  const key = (id: string) => scopedThreadKey(scopeThreadRef(local, ThreadId.make(id)));
  const threads = [
    thread({ id: "root" }),
    thread({ id: "fork", root: "root", parent: "root", kind: "fork" }),
    thread({ id: "agent", root: "root", parent: "root", kind: "subagent" }),
    thread({ id: "nested", root: "root", parent: "agent", kind: "subagent" }),
    thread({ id: "loop-a", root: "root", parent: "loop-b", kind: "subagent" }),
    thread({ id: "loop-b", root: "root", parent: "loop-a", kind: "subagent" }),
  ];

  it.each([
    { open: "agent", rows: ["root", "agent"], expected: "agent" },
    { open: "nested", rows: ["root", "agent"], expected: "agent" },
    { open: "nested", rows: ["root"], expected: "root" },
    { open: "fork", rows: ["root"], expected: null },
    { open: "loop-a", rows: ["root"], expected: null },
  ])("$open with rows $rows is shown by $expected", ({ open, rows, expected }) => {
    expect(
      resolveSidebarTreeRowKey({
        threadKey: key(open),
        threads,
        rowKeys: new Set(rows.map(key)),
        delegatedUnderParent: none,
      }),
    ).toBe(expected === null ? null : key(expected));
  });
});

describe("resolveSidebarTreeMark", () => {
  it.each([
    { kind: null, status: "failed", isWoke: true, isUnread: true, mark: "failed", prominent: true },
    {
      kind: null,
      status: "working",
      isWoke: true,
      isUnread: true,
      mark: "working",
      prominent: false,
    },
    { kind: null, status: "ready", isWoke: true, isUnread: true, mark: "woke", prominent: false },
    { kind: null, status: "ready", isWoke: false, isUnread: true, mark: "fresh", prominent: true },
    { kind: null, status: "ready", isWoke: false, isUnread: false, mark: "idle", prominent: false },
    {
      kind: "side-chat",
      status: "ready",
      isWoke: false,
      isUnread: true,
      mark: "fresh",
      prominent: true,
    },
    {
      kind: "subagent",
      status: "ready",
      isWoke: false,
      isUnread: true,
      mark: "idle",
      prominent: false,
    },
    {
      kind: "subagent",
      status: "input",
      isWoke: false,
      isUnread: true,
      mark: "question",
      prominent: true,
    },
  ] as const)(
    "$kind $status, woke=$isWoke, unread=$isUnread is $mark",
    ({ kind, status, isWoke, isUnread, mark, prominent }) => {
      expect(resolveSidebarTreeMark({ kind, status, isWoke, isUnread })).toBe(mark);
      expect(isSidebarTreeMarkProminent(mark)).toBe(prominent);
    },
  );
});

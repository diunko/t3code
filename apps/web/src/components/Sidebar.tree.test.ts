import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../test-fixtures";
import type { Thread } from "../types";
import {
  buildSidebarTree,
  type SidebarTreePlace,
  isSidebarTreeMarkProminent,
  resolveSidebarTreeMark,
  resolveSidebarTreeRowKey,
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
  readonly state?: "input" | "failed" | "running" | "unread";
  /** A subagent spawned by its provider; others are delegates. */
  readonly native?: true;
  readonly live?: true;
  readonly override?: "settled" | "active";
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

const atHour = (hour: number) => `2026-01-01T${String(hour).padStart(2, "0")}:00:00.000Z`;

function thread(spec: Spec): Thread {
  const at = atHour(spec.at ?? 0);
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
    ...(spec.state === "unread"
      ? {
          runtime: runtime("completed"),
          lastVisitedAt: "2025-12-31T00:00:00.000Z",
          latestRun: {
            runId: "run" as never,
            status: "completed" as const,
            requestedAt: at,
            startedAt: at,
            completedAt: at,
            assistantMessageId: null,
          },
        }
      : {}),
    settledOverride: spec.override ?? null,
    ...spec.overrides,
  });
  return {
    ...shell,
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
function outline(projects: ReturnType<typeof build>["active"]): string[] {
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
    sections: { active, working, settled },
    places,
    members,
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

  it.each<{
    readonly name: string;
    readonly input: BuildInput;
    readonly active?: readonly string[];
    readonly working?: readonly string[];
    readonly settled?: readonly string[];
  }>([
    {
      name: "puts every fork one step under the lead, newest first, however deep its history",
      input: { active: [fork("deep", "older", 3), fork("older", "root", 2), root] },
      active: ["p", "  root", "    deep", "    older"],
    },
    {
      name: "puts subagents and side chats one step under their own parent, up to three steps",
      input: {
        active: [root, fork("fork", "root", 5)],
        members: [
          child("s1", "fork", "subagent"),
          child("s2", "s1", "subagent"),
          child("s3", "s2", "subagent"),
          child("chat", "root", "side-chat", 9),
        ],
      },
      active: ["p", "  root", "    chat", "    fork", "      s1", "        s2", "        s3"],
    },
    {
      name: "splits a family across sections and takes side chats to their parent's section",
      input: {
        active: [root],
        working: [fork("busy", "root", 2)],
        members: [child("chat", "root", "side-chat"), child("aside", "busy", "side-chat")],
      },
      active: ["p", "  root", "    chat"],
      working: ["p", "  busy", "    aside"],
    },
    {
      name: "shows the most recent member as lead while the root is elsewhere",
      input: {
        active: [fork("a", "root", 2), fork("b", "a", 4), fork("c", "root", 3)],
        elsewhere: [{ ...root, overrides: { settledOverride: "settled" } }],
      },
      active: ["p", "  b", "    c", "    a"],
    },
    {
      name: "keeps a delegate with its parent and sends a finished native agent to Settled",
      input: {
        active: [root],
        members: [
          child("delegate", "root", "subagent", 2),
          child("native", "root", "subagent", 3, { native: true }),
        ],
      },
      active: ["p", "  root", "    delegate"],
      settled: ["p", "  (root)", "    native"],
    },
    {
      name: "sends any working agent to Working and any that asks to the active tree",
      input: {
        active: [root],
        members: [
          child("delegate", "root", "subagent", 2, { live: true }),
          child("native", "root", "subagent", 3, { native: true, live: true }),
          child("asking", "root", "subagent", 4, { native: true, live: true, state: "input" }),
        ],
      },
      active: ["p", "  root", "    asking"],
      working: ["p", "  (root)", "    native", "    delegate"],
    },
    {
      name: "takes a settled parent's agents and side chats along, but not its forks",
      input: {
        active: [fork("fork", "root", 5)],
        settled: [{ ...root, override: "settled" }],
        members: [
          child("delegate", "root", "subagent", 3),
          child("nested", "delegate", "subagent", 2),
          child("chat", "root", "side-chat", 1),
        ],
      },
      active: ["p", "  fork"],
      settled: ["p", "  root", "    delegate", "      nested", "    chat"],
    },
    {
      name: "shows a settled parent's kept-open, working and asking members where they belong",
      input: {
        active: [fork("fork", "root", 5)],
        settled: [{ ...root, override: "settled" }],
        members: [
          child("kept", "root", "subagent", 4, { override: "active" }),
          child("under-kept", "kept", "subagent", 3),
          child("busy", "root", "subagent", 2, { live: true }),
          child("asking", "root", "subagent", 1, { live: true, state: "input" }),
          child("asking-chat", "root", "side-chat", 0, { state: "input" }),
        ],
      },
      active: [
        "p",
        "  (root)",
        "    fork",
        "    kept",
        "      under-kept",
        "    asking",
        "    asking-chat",
      ],
      working: ["p", "  (root)", "    busy"],
      settled: ["p", "  root"],
    },
    {
      name: "shows every ancestor between a member and its place as context",
      input: {
        active: [root],
        members: [
          child("settled", "root", "subagent", 2, { override: "settled" }),
          child("kept", "settled", "subagent", 1, { override: "active" }),
          child("lost", "gone", "subagent"),
        ],
      },
      active: ["p", "  root", "    (settled)", "      kept", "    lost"],
      settled: ["p", "  (root)", "    settled"],
    },
    {
      name: "shows a pinned thread's agents and side chats under it as context, not its forks",
      input: {
        active: [fork("fork", "root", 9)],
        pinned: [root, { id: "quiet" }],
        members: [
          child("delegate", "root", "subagent", 2),
          child("chat", "root", "side-chat", 1),
          child("native", "root", "subagent", 1, { native: true }),
        ],
      },
      active: ["p", "  (root)", "    fork", "    delegate", "    chat"],
      settled: ["p", "  (root)", "    native"],
    },
    {
      name: "hides a snoozed thread's finished members and shows its live ones",
      input: {
        snoozed: [root],
        members: [
          child("delegate", "root", "subagent"),
          child("chat", "root", "side-chat"),
          child("busy", "root", "subagent", 0, { live: true }),
        ],
      },
      working: ["p", "  (root)", "    busy"],
    },
    {
      name: "brings no agents for a settled thread its shelf does not show, except open ones",
      input: {
        settledUnshown: [{ ...root, override: "settled" }],
        members: [
          child("settled", "root", "subagent"),
          child("kept", "root", "subagent", 0, { override: "active" }),
        ],
      },
      active: ["p", "  (root)", "    kept"],
    },
    {
      name: "keeps a settled side chat's own row, and its agents under it",
      input: {
        active: [root],
        settled: [child("chat", "root", "side-chat", 1, { override: "settled" })],
        members: [child("agent", "chat", "subagent")],
      },
      active: ["p", "  root"],
      settled: ["p", "  (root)", "    chat", "      agent"],
    },
    {
      name: "limits each parent's settled agents, newest first, and counts the rest",
      input: {
        settled: [
          { ...root, override: "settled" },
          { id: "other", override: "settled" },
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
      name: "shows only live agents, past idle ones, where finished agents are not served",
      input: {
        active: [root],
        members: [
          child("idle", "root", "subagent"),
          child("under-idle", "idle", "subagent", 2, { live: true, state: "input" }),
          child("native", "root", "subagent", 0, { native: true }),
        ],
        agentEnvironmentIds: new Set(),
      },
      active: ["p", "  root", "    under-idle"],
    },
    {
      name: "ignores members caught in a lineage cycle",
      input: {
        active: [root],
        members: [child("x", "y", "subagent"), child("y", "x", "subagent")],
      },
      active: ["p", "  root"],
    },
    {
      name: "orders families and projects by their most urgent member, then recency",
      input: {
        active: [
          { id: "idle-new", at: 20 },
          { id: "idle-old", at: 3 },
          { id: "asked", at: 1, project: "q" },
          fork("failed", "root", 2, { state: "failed" }),
          root,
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
        "    failed",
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
      name: "merges a logical project across environments but not their families",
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

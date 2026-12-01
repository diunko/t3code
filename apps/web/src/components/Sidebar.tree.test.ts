import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../test-fixtures";
import type { Thread } from "../types";
import {
  buildSidebarTree,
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
  return makeThreadFixture({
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
    ...spec.overrides,
  });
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

/** Renders a section as its project names and indented thread ids. */
function outline(projects: ReturnType<typeof build>["active"]): string[] {
  return projects.flatMap(({ group, rows }) => [
    group?.projectKey ?? "unknown",
    ...rows.map((row) => `${"  ".repeat(row.depth + 1)}${row.thread.id}`),
  ]);
}

function build(input: {
  readonly active?: readonly Spec[];
  readonly working?: readonly Spec[];
  readonly members?: readonly Spec[];
  readonly elsewhere?: readonly Spec[];
  readonly delegatedUnderParent?: ReadonlySet<string>;
}) {
  const active = (input.active ?? []).map(thread);
  const working = (input.working ?? []).map(thread);
  const members = (input.members ?? []).map(thread);
  return buildSidebarTree({
    sections: { active, working },
    members,
    threads: [...active, ...working, ...members, ...(input.elsewhere ?? []).map(thread)],
    groups,
    delegatedUnderParent: input.delegatedUnderParent ?? none,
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
    readonly input: Parameters<typeof build>[0];
    readonly active: readonly string[];
    readonly working?: readonly string[];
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
      name: "splits a family across sections and takes members to their parent's section",
      input: {
        active: [root],
        working: [fork("busy", "root", 2)],
        members: [child("chat", "root", "side-chat"), child("agent", "busy", "subagent")],
      },
      active: ["p", "  root", "    chat"],
      working: ["p", "  busy", "    agent"],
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
      name: "leaves members out with a parent that has no row in these sections",
      input: {
        active: [fork("fork", "root", 2)],
        members: [child("chat", "root", "side-chat"), child("agent", "chat", "subagent")],
        elsewhere: [{ ...root, overrides: { pinnedAt: atHour(1) } }],
      },
      active: ["p", "  fork"],
    },
    {
      name: "leaves a settled side chat's subagents out",
      input: {
        active: [root],
        members: [child("agent", "chat", "subagent")],
        elsewhere: [
          child("chat", "root", "side-chat", 0, { overrides: { settledOverride: "settled" } }),
        ],
      },
      active: ["p", "  root"],
    },
    {
      name: "attaches past an idle subagent and past a thread this client does not hold",
      input: {
        active: [root],
        members: [child("under-idle", "idle", "subagent", 2), child("lost", "gone", "subagent")],
        elsewhere: [child("idle", "root", "subagent")],
      },
      active: ["p", "  root", "    under-idle", "    lost"],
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
          scopedThreadKey(scopeThreadRef(remote, ThreadId.make("task"))),
        ]),
      },
      active: ["p", "  root", "    task"],
    },
  ])("$name", ({ input, active, working = [] }) => {
    const tree = build(input);
    expect(outline(tree.active)).toEqual(active);
    expect(outline(tree.working)).toEqual(working);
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
    { status: "failed", isWoke: true, isUnread: true, mark: "failed", prominent: true },
    { status: "working", isWoke: true, isUnread: true, mark: "working", prominent: false },
    { status: "ready", isWoke: true, isUnread: true, mark: "woke", prominent: false },
    { status: "ready", isWoke: false, isUnread: true, mark: "fresh", prominent: true },
    { status: "ready", isWoke: false, isUnread: false, mark: "idle", prominent: false },
  ] as const)(
    "$status, woke=$isWoke, unread=$isUnread is $mark",
    ({ status, isWoke, isUnread, mark, prominent }) => {
      expect(resolveSidebarTreeMark({ status, isWoke, isUnread })).toBe(mark);
      expect(isSidebarTreeMarkProminent(mark)).toBe(prominent);
    },
  );
});

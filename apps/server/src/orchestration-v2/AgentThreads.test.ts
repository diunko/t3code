import { describe, expect, it } from "@effect/vitest";
import type {
  ApplicationStoredEvent,
  OrchestrationV2GetAgentThreadsInput,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { isLiveSubagentShell, ProjectId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  loadAgentThreads,
  MAX_AGENT_THREADS,
  selectOpenAgentThreads,
  selectSettledAgentThreads,
} from "./AgentThreads.ts";
import {
  activeShellRowsForSubscriber,
  omitOlderSettledShells,
  shellStreamItemFromThreadShell,
  shouldPublishShellApplicationEvent,
} from "./ShellStream.ts";

const DAY = 24 * 60 * 60 * 1000;

type Row = OrchestrationV2ThreadShell;

interface RowOptions {
  readonly parent?: string;
  readonly kind?: "fork" | "subagent" | "side-chat";
  readonly native?: true;
  readonly live?: true;
  readonly override?: "settled" | "active";
  /** Settled with what hangs under it. */
  readonly branch?: true;
  readonly moved?: string;
  /** Failed, or was kept open, before or after the branches settled. */
  readonly failed?: "before" | "since";
  readonly kept?: "before";
  /** Days since a settled thread settled. */
  readonly daysAgo?: number;
}

function row(id: string, options: RowOptions = {}): Row {
  const { parent, kind = parent === undefined ? undefined : "subagent" } = options;
  return {
    id: ThreadId.make(id),
    projectId: ProjectId.make("project"),
    creationSource: options.native ? "provider" : kind === "subagent" ? "mcp" : "web",
    lineage: {
      parentThreadId: parent === undefined ? null : ThreadId.make(parent),
      relationshipToParent: kind === undefined ? null : kind === "side-chat" ? "fork" : kind,
      rootThreadId: ThreadId.make(kind === undefined ? id : "root"),
      ...(kind === "side-chat" ? { sideChat: true } : {}),
    },
    status: options.live ? "running" : options.failed ? "failed" : "completed",
    activityRunStatus: options.live ? "running" : null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    archivedAt: null,
    settledOverride: options.branch ? "settled" : (options.override ?? null),
    settledBranch: options.branch,
    treeParent: options.moved,
    createdAt: DateTime.makeUnsafe(0),
    unsettledAt:
      options.override === "active"
        ? DateTime.makeUnsafe(options.kept === "before" ? DAY : 2000 * DAY)
        : null,
    latestRunCompletedAt: DateTime.makeUnsafe(options.failed === "since" ? 2000 * DAY : DAY),
    settledAt:
      options.branch || options.override === "settled"
        ? DateTime.makeUnsafe((1000 - (options.daysAgo ?? 0)) * DAY)
        : null,
  } as unknown as Row;
}

const indexOf = (rows: ReadonlyArray<Row>) =>
  rows.map((thread) => ({
    ...thread,
    pinnedAt: null,
    snoozedUntil: null,
    latestRunCompletedAt: thread.latestRunCompletedAt ?? null,
    failed: thread.status === "failed",
    mayBeLive: isLiveSubagentShell(thread),
  }));

describe("selectOpenAgentThreads", () => {
  it.each<{
    readonly name: string;
    readonly rows: ReadonlyArray<Row>;
    readonly agents: ReadonlyArray<string>;
    readonly ancestors?: ReadonlyArray<string>;
  }>([
    {
      name: "takes open delegates and agents kept open",
      rows: [
        row("root"),
        row("delegate", { parent: "root" }),
        row("native", { parent: "root", native: true }),
        row("kept-native", { parent: "root", native: true, override: "active" }),
        row("settled", { parent: "root", override: "settled" }),
      ],
      agents: ["delegate", "kept-native"],
    },
    {
      name: "takes a delegate under a finished native agent, with that agent",
      rows: [
        row("root"),
        row("native", { parent: "root", native: true }),
        row("delegate", { parent: "native" }),
      ],
      agents: ["delegate"],
      ancestors: ["native"],
    },
    {
      name: "takes the agents of a thread settled by itself, with that thread",
      rows: [row("root", { override: "settled" }), row("delegate", { parent: "root" })],
      agents: ["delegate"],
      ancestors: ["root"],
    },
    {
      name: "leaves out what a settled branch takes, but not what was kept open or failed in it",
      rows: [
        row("root", { branch: true }),
        row("delegate", { parent: "root" }),
        row("nested", { parent: "delegate" }),
        row("kept", { parent: "delegate", override: "active" }),
        row("under-kept", { parent: "kept" }),
        row("failed", { parent: "root", native: true, failed: "since" }),
        row("failed-before", { parent: "root", native: true, failed: "before" }),
        row("kept-before", { parent: "root", override: "active", kept: "before" }),
      ],
      agents: ["kept", "under-kept", "failed"],
      ancestors: ["delegate", "root"],
    },
    {
      name: "leaves out the agents of a settled branch's side chats and forks, unless outdented",
      rows: [
        row("root", { branch: true }),
        row("chat", { parent: "root", kind: "side-chat" }),
        row("of-chat", { parent: "chat" }),
        row("fork", { parent: "root", kind: "fork" }),
        row("of-fork", { parent: "fork" }),
        row("moved", { parent: "fork", kind: "fork", moved: "top-level" }),
        row("of-moved", { parent: "moved" }),
      ],
      agents: ["of-moved"],
      ancestors: ["root"],
    },
    {
      name: "brings the settled ancestors of unsettled threads, agents or not",
      rows: [
        row("root", { override: "settled" }),
        row("fork", { parent: "root", kind: "fork", override: "settled" }),
        row("open", { parent: "fork", kind: "fork" }),
        row("lost", { parent: "gone", kind: "fork" }),
        row("other", { override: "settled" }),
      ],
      agents: [],
      ancestors: ["fork", "root"],
    },
    {
      name: "brings a moved thread's place past an ancestor that is gone",
      rows: [
        row("root"),
        row("place", { parent: "root", kind: "fork", override: "settled" }),
        row("moved", { parent: "gone", kind: "fork", moved: "place" }),
      ],
      agents: [],
      ancestors: ["place"],
    },
    {
      name: "follows a promote: a settled branch takes what it was promoted over",
      rows: [
        row("root", { moved: "promoted" }),
        row("promoted", { parent: "root", kind: "fork", moved: "top-level", branch: true }),
        row("delegate", { parent: "root" }),
        row("kept", { parent: "delegate", override: "active" }),
      ],
      agents: ["kept"],
      ancestors: ["delegate", "promoted"],
    },
    {
      name: "brings the settled parent that a thread was promoted over, and what hangs above both",
      rows: [
        row("root", { override: "settled" }),
        row("parent", { parent: "root", kind: "fork", override: "settled", moved: "promoted" }),
        row("promoted", { parent: "parent", kind: "fork", moved: "root" }),
        row("of-parent", { parent: "parent" }),
      ],
      agents: ["of-parent"],
      ancestors: ["parent", "root"],
    },
    {
      name: "survives a loop of moved threads",
      rows: [
        row("root", { override: "settled", moved: "fork" }),
        row("fork", { parent: "root", kind: "fork", override: "settled" }),
        row("delegate", { parent: "fork" }),
      ],
      agents: ["delegate"],
      ancestors: ["fork", "root"],
    },
    {
      name: "brings the finished agents that live ones run under",
      rows: [
        row("root"),
        row("native", { parent: "root", native: true }),
        row("live", { parent: "native", native: true, live: true }),
      ],
      agents: [],
      ancestors: ["native"],
    },
    {
      name: "survives a cycle and leaves out agents with nothing left to hang on",
      rows: [row("a", { parent: "b" }), row("b", { parent: "a" }), row("lost", { parent: "gone" })],
      agents: ["a", "b"],
    },
  ])("$name", ({ rows, agents, ancestors = [] }) => {
    const selection = selectOpenAgentThreads(indexOf(rows));
    expect(selection.agentIds).toEqual(agents);
    expect(selection.ancestorIds).toEqual(ancestors);
  });

  it("sends at most the cap, the most recently updated ones", () => {
    const agents = Array.from({ length: MAX_AGENT_THREADS + 5 }, (_, index) =>
      row(`agent-${index}`, { parent: "root" }),
    );
    const { agentIds } = selectOpenAgentThreads(indexOf([row("root"), ...agents]));
    expect(agentIds).toHaveLength(MAX_AGENT_THREADS);
    expect(agentIds[0]).toBe("agent-5");
  });
});

describe("selectSettledAgentThreads", () => {
  const rows = [
    row("active"),
    ...[1, 2, 3].map((n) => row(`native-${n}`, { parent: "active", native: true })),
    row("hidden-child", { parent: "native-1", native: true }),
    row("shown-child", { parent: "native-3", native: true }),
    row("open", { parent: "active" }),
    row("under-open", { parent: "open", native: true }),
    row("named", { branch: true }),
    row("under-named", { parent: "named" }),
    row("named-fork", { parent: "named", kind: "fork" }),
    row("under-named-fork", { parent: "named-fork", native: true }),
    row("other", { branch: true }),
    row("under-other", { parent: "other" }),
    row("other-fork", { parent: "other", kind: "fork" }),
    row("under-other-fork", { parent: "other-fork", native: true }),
    row("above", { override: "settled" }),
    row("named-too", { parent: "above", kind: "fork", override: "settled" }),
  ];

  it("takes each parent's newest under unsettled and named threads, and counts them all", () => {
    const selection = selectSettledAgentThreads(indexOf(rows), {
      threadIds: [ThreadId.make("named"), ThreadId.make("named-too")],
      perParent: 2,
    });
    expect(selection.ancestorIds).toEqual(["above"]);
    expect(selection.agentIds.toSorted()).toEqual([
      "native-2",
      "native-3",
      "shown-child",
      "under-named",
      "under-named-fork",
      "under-open",
    ]);
    expect(Object.fromEntries(selection.settledCounts)).toEqual({
      active: 3,
      "native-3": 1,
      open: 1,
      named: 1,
      "named-fork": 1,
    });
  });

  it("spends the cap on the most recently updated parents", () => {
    const parents = Array.from({ length: MAX_AGENT_THREADS + 1 }, (_, index) => `parent-${index}`);
    const { agentIds, settledCounts } = selectSettledAgentThreads(
      indexOf(
        parents.flatMap((parent) => [row(parent), row(`of-${parent}`, { parent, native: true })]),
      ),
      { threadIds: [], perParent: 3 },
    );
    expect(agentIds).toHaveLength(MAX_AGENT_THREADS);
    expect(agentIds[0]).toBe(`of-parent-${MAX_AGENT_THREADS}`);
    expect(agentIds).not.toContain("of-parent-0");
    expect(settledCounts.size).toBe(parents.length);
  });
});

const load = (rows: ReadonlyArray<Row>, query: OrchestrationV2GetAgentThreadsInput) =>
  Effect.gen(function* () {
    return yield* loadAgentThreads({
      sql: yield* SqlClient.SqlClient,
      listShellIndex: Effect.succeed(indexOf(rows)),
      readThreads: (threadIds) =>
        Effect.succeed(
          Effect.succeed({
            schemaVersion: 1,
            snapshotSequence: 1,
            threads: rows.filter((thread) => threadIds.includes(thread.id)),
            archivedThreads: [],
          }),
        ),
      latestSequence: Effect.succeed(1),
      query,
    });
  });

it.effect("a settled read counts an agent that only might have been live", () =>
  Effect.gen(function* () {
    const rows = [
      row("root"),
      row("idle", { parent: "root", native: true }),
      row("live", { parent: "root", native: true, live: true }),
      row("looks-live", { parent: "root", native: true }),
    ];
    const read = yield* loadAgentThreads({
      sql: yield* SqlClient.SqlClient,
      listShellIndex: Effect.succeed(
        indexOf(rows).map((entry) =>
          entry.id === "looks-live" ? { ...entry, mayBeLive: true } : entry,
        ),
      ),
      readThreads: () =>
        Effect.succeed(
          Effect.succeed({
            schemaVersion: 1,
            snapshotSequence: 1,
            threads: rows.slice(1),
            archivedThreads: [],
          }),
        ),
      latestSequence: Effect.succeed(1),
      query: { settled: { threadIds: [], perParent: 1 } },
    });
    expect(read.threads.map(({ id }) => id)).toEqual(["idle", "looks-live"]);
    expect(read.settledCounts).toEqual([{ parentThreadId: "root", count: 2 }]);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

/** What a threads tree client holds: its trimmed shell, and its read of the open agents. */
const connect = Effect.fnUntraced(function* (rows: ReadonlyArray<Row>) {
  const subscriber = activeShellRowsForSubscriber(rows, true);
  const shell = omitOlderSettledShells({
    threads: subscriber.threads,
    snapshotSequence: 1,
    now: DateTime.makeUnsafe(1000 * DAY),
  }).threads;
  return {
    shell: new Map(shell.map((thread) => [thread.id, thread] as const)),
    agents: (yield* load(rows, {})).threads,
    subagentThreadIds: subscriber.subagentThreadIds,
  };
});

const heldRows = (held: {
  readonly shell: ReadonlyMap<ThreadId, Row>;
  readonly agents: ReadonlyArray<Row>;
}) => [...held.agents.filter(({ id }) => !held.shell.has(id)), ...held.shell.values()];

const openAgents = (rows: ReadonlyArray<Row>) => {
  const ids = new Set(selectOpenAgentThreads(indexOf(rows)).agentIds);
  return rows
    .filter((thread) => ids.has(thread.id) && !isLiveSubagentShell(thread))
    .map(({ id }) => id)
    .toSorted();
};

// The 25 newest settled threads stay in every shell, so "old" and its agents are outside it.
const newest = Array.from({ length: 25 }, (_, index) =>
  row(`newest-${index}`, { override: "settled", daysAgo: 1 }),
);
const before = [
  ...newest,
  row("old", { branch: true, daysAgo: 90 }),
  row("old-agent", { parent: "old" }),
  row("root"),
  row("delegate", { parent: "root" }),
  row("busy", { parent: "root", live: true }),
  row("busy-native", { parent: "root", native: true, live: true }),
  row("native", { parent: "root", native: true }),
  row("settled", { parent: "root", override: "settled" }),
  row("done", { branch: true, daysAgo: 0 }),
  row("done-agent", { parent: "done" }),
  row("done-fork", { parent: "done", kind: "fork" }),
  row("fork-agent", { parent: "done-fork" }),
];

describe("a connected client's open agents", () => {
  it.effect.each<{
    readonly name: string;
    readonly event: string;
    /** The thread's row after the event; null when it is gone. */
    readonly after: Row | null;
    readonly id: string;
    /** The client reads again when a settlement changes or an omitted thread comes back. */
    readonly rereads?: true;
    readonly open: ReadonlyArray<string>;
  }>([
    {
      name: "a delegate finishes",
      event: "run.updated",
      id: "busy",
      after: row("busy", { parent: "root" }),
      open: ["busy", "delegate"],
    },
    {
      name: "a native agent finishes",
      event: "run.updated",
      id: "busy-native",
      after: row("busy-native", { parent: "root", native: true }),
      open: ["delegate"],
    },
    {
      name: "an agent only the read holds settles",
      event: "thread.settled",
      id: "delegate",
      after: row("delegate", { parent: "root", override: "settled" }),
      open: [],
    },
    {
      name: "an agent the client never held is kept open",
      event: "thread.unsettled",
      id: "native",
      after: row("native", { parent: "root", native: true, override: "active" }),
      open: ["delegate", "native"],
    },
    {
      name: "a settled agent is kept open",
      event: "thread.unsettled",
      id: "settled",
      after: row("settled", { parent: "root", override: "active" }),
      open: ["delegate", "settled"],
    },
    {
      name: "an agent is archived",
      event: "thread.archived",
      id: "delegate",
      after: { ...row("delegate", { parent: "root" }), archivedAt: DateTime.makeUnsafe(0) },
      open: [],
    },
    {
      name: "an agent is deleted",
      event: "thread.deleted",
      id: "delegate",
      after: null,
      open: [],
    },
    {
      name: "a branch settles, writing nothing to its agents",
      event: "thread.settled",
      id: "root",
      after: row("root", { branch: true }),
      open: [],
    },
    {
      name: "a thread settles by itself",
      event: "thread.settled",
      id: "root",
      after: row("root", { override: "settled" }),
      open: ["delegate"],
    },
    {
      name: "a branch is un-settled",
      event: "thread.unsettled",
      id: "done",
      after: row("done", { override: "active" }),
      rereads: true,
      open: ["delegate", "done-agent", "fork-agent"],
    },
    {
      name: "a fork is outdented from a settled branch",
      event: "thread.tree-updated",
      id: "done-fork",
      after: row("done-fork", { parent: "done", kind: "fork", moved: "top-level" }),
      rereads: true,
      open: ["delegate", "fork-agent"],
    },
    {
      name: "a branch older than the shell's cut is un-settled",
      event: "thread.unsettled",
      id: "old",
      after: row("old", { override: "active" }),
      rereads: true,
      open: ["delegate", "old-agent"],
    },
  ])("$name", ({ event, id, after, rereads, open }) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make(id);
      const held = yield* connect(before);
      expect(openAgents(heldRows(held))).toEqual(["delegate"]);

      const rows = before.flatMap((thread) =>
        thread.id !== id ? [thread] : after === null || after.archivedAt !== null ? [] : [after],
      );
      const stored = { event: { threadId, type: event } } as ApplicationStoredEvent;
      expect(shouldPublishShellApplicationEvent(stored, held.subagentThreadIds)).toBe(true);
      const item = shellStreamItemFromThreadShell({
        stored: { sequence: 2, event: { threadId } },
        shell: after,
      });
      if (item.kind === "thread.updated") held.shell.set(threadId, item.thread);
      else {
        held.shell.delete(threadId);
        held.agents = held.agents.filter((thread) => thread.id !== threadId);
      }
      if (rereads) held.agents = (yield* load(rows, {})).threads;

      // The delta path and a fresh snapshot agree.
      expect(openAgents(heldRows(held))).toEqual(open);
      expect(openAgents(heldRows(yield* connect(rows)))).toEqual(open);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});

import {
  EnvironmentId,
  ORCHESTRATION_V2_WS_METHODS,
  ThreadId,
  type OrchestrationV2AgentThreads,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type * as RpcSession from "../rpc/session.ts";
import { createAgentThreadAtoms, staleAgentThreadReads } from "./agentThreads.ts";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "./shell.ts";
import { createThreadFamilyAtoms } from "./threadFamilies.ts";

const environmentId = EnvironmentId.make("environment-agents");

const row = (
  id: string,
  options: {
    readonly parent?: string;
    readonly live?: true;
    readonly kind?: "fork";
    readonly override?: "settled" | "active";
    readonly treeParent?: string;
    readonly branch?: true;
    readonly createdAt?: number;
    readonly title?: string;
  } = {},
) =>
  ({
    id: ThreadId.make(id),
    title: options.title ?? id,
    creationSource: options.parent === undefined ? "web" : "mcp",
    lineage: {
      parentThreadId: options.parent === undefined ? null : ThreadId.make(options.parent),
      relationshipToParent: options.parent === undefined ? null : (options.kind ?? "subagent"),
      rootThreadId: ThreadId.make(options.parent ?? id),
    },
    status: options.live ? "running" : "completed",
    activityRunStatus: options.live ? "running" : null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    settledOverride: options.override ?? null,
    settledBranch: options.branch,
    treeParent: options.treeParent,
    createdAt: DateTime.makeUnsafe(options.createdAt ?? 1),
  }) as unknown as OrchestrationV2ThreadShell;

describe("staleAgentThreadReads", () => {
  const base = [row("root", { createdAt: 5 }), row("agent", { parent: "root", live: true })];
  it.each<{
    readonly name: string;
    /** The shells before `next`, oldest first; `base` when left out. */
    readonly before?: ReadonlyArray<ReadonlyArray<OrchestrationV2ThreadShell>>;
    readonly next: ReadonlyArray<OrchestrationV2ThreadShell>;
    readonly open: boolean;
    readonly settled: boolean;
  }>([
    {
      name: "a title changes",
      next: [row("root", { createdAt: 5, title: "Renamed" }), base[1]!],
      open: false,
      settled: false,
    },
    {
      name: "a thread is created",
      next: [...base, row("new", { createdAt: 9 })],
      open: false,
      settled: false,
    },
    {
      name: "an agent starts",
      next: [...base, row("new", { parent: "root", live: true, createdAt: 9 })],
      open: false,
      settled: false,
    },
    {
      name: "an agent stops",
      next: [base[0]!, row("agent", { parent: "root" })],
      open: false,
      settled: true,
    },
    { name: "an agent leaves", next: [base[0]!], open: false, settled: true },
    {
      name: "a thread settles or is un-settled",
      next: [row("root", { createdAt: 5, override: "settled" }), base[1]!],
      open: true,
      settled: true,
    },
    {
      name: "a settled thread's branch goes along or comes back",
      before: [[row("root", { createdAt: 5, override: "settled" })]],
      next: [row("root", { createdAt: 5, override: "settled", branch: true })],
      open: true,
      settled: true,
    },
    {
      name: "a fork is outdented or indented",
      before: [[row("fork", { createdAt: 5 })]],
      next: [row("fork", { createdAt: 5, treeParent: "top-level" })],
      open: true,
      settled: true,
    },
    {
      name: "a thread the shell left out is forked",
      next: [...base, row("new", { parent: "old", kind: "fork", createdAt: 9 })],
      open: true,
      settled: true,
    },
    {
      name: "a held settled thread, whose ancestors may not be held, is forked",
      before: [[row("done", { parent: "old", kind: "fork", override: "settled", createdAt: 5 })]],
      next: [
        row("done", { parent: "old", kind: "fork", override: "settled", createdAt: 5 }),
        row("new", { parent: "done", kind: "fork", createdAt: 9 }),
      ],
      open: true,
      settled: true,
    },
    {
      name: "a thread the shell had left out arrives",
      next: [...base, row("old", { createdAt: 2 })],
      open: true,
      settled: true,
    },
    {
      name: "the newest thread comes back from the archive",
      before: [base, [base[1]!]],
      next: base,
      open: true,
      settled: true,
    },
  ])("$name: open $open, settled $settled", ({ before = [base], next, open, settled }) => {
    let marks: Parameters<typeof staleAgentThreadReads>[0] = {
      marks: new Map(),
      newestCreatedMs: 0,
    };
    for (const threads of before) marks = staleAgentThreadReads(marks, threads).marks;
    expect(staleAgentThreadReads(marks, next)).toMatchObject({ open, settled });
  });
});

// The atoms over a fake connected environment that answers each read from `replies`, in order.
const makeAtoms = Effect.fn(function* () {
  const replies = yield* Queue.unbounded<OrchestrationV2AgentThreads>();
  const requests = yield* Queue.unbounded<unknown>();
  const client = {
    [ORCHESTRATION_V2_WS_METHODS.getAgentThreads]: (input: unknown) =>
      Queue.offer(requests, input).pipe(Effect.andThen(Queue.take(replies))),
  } as unknown as WsRpcProtocolClient;
  const session = {
    client,
    initialConfig: Effect.succeed({} as never),
    ready: Effect.void,
    probe: Effect.void,
    closed: Effect.never,
  } as unknown as RpcSession.RpcSession;
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new PrimaryConnectionTarget({
      environmentId,
      label: "Agents environment",
      httpBaseUrl: "https://agents.example.test",
      wsBaseUrl: "wss://agents.example.test",
    }),
    state: yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      network: "online",
      phase: "connected",
      attempt: 1,
      generation: 1,
    }),
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_environmentId, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _environmentId,
    stream,
  ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(
        EnvironmentRegistry.EnvironmentRegistry,
        EnvironmentRegistry.EnvironmentRegistry.of({
          run,
          followStream,
        } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
      ),
      // The test's clock, so a re-read's wait moves with `TestClock.adjust`.
      Layer.succeed(Clock.Clock, yield* Clock.Clock),
    ),
  );
  const shellState = Atom.make<AsyncResult.AsyncResult<EnvironmentShellState>>(
    AsyncResult.success(EMPTY_SHELL_STATE),
  );
  const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (registry) =>
    Effect.sync(() => registry.dispose()),
  );
  const families = createThreadFamilyAtoms(runtime, () => shellState);
  const agents = createAgentThreadAtoms(runtime, () => shellState);
  registry.mount(families.unlistedThreadsAtom(environmentId));
  return {
    replies,
    requests,
    registry,
    agents,
    families,
    unlisted: () =>
      registry.get(families.unlistedThreadsAtom(environmentId)).map((thread) => thread.id),
    listed: () =>
      registry.get(families.snapshotAtom(environmentId))?.threads.map((thread) => thread.id),
    untilUnlisted: (ids: ReadonlyArray<string>) =>
      AtomRegistry.toStream(registry, families.unlistedThreadsAtom(environmentId)).pipe(
        Stream.filter((threads) => threads.map(({ id }) => id).join() === ids.join()),
        Stream.runHead,
      ),
    setShell: (
      generation: number,
      threads: ReadonlyArray<OrchestrationV2ThreadShell>,
      removedAt: ReadonlyMap<ThreadId, number> = new Map(),
    ) =>
      registry.set(
        shellState,
        AsyncResult.success({
          ...EMPTY_SHELL_STATE,
          generation,
          removedAt,
          status: "live" as const,
          snapshot: Option.some({
            schemaVersion: 1,
            snapshotSequence: 1,
            projects: [],
            threads,
            archivedThreads: [],
          } as unknown as OrchestrationV2ShellSnapshot),
        }),
      ),
  };
});

const reply = (
  snapshotSequence: number,
  ids: ReadonlyArray<string>,
): OrchestrationV2AgentThreads => ({
  snapshotSequence,
  threads: ids.map((id) => row(id, { parent: "root" })),
  settledCounts: [],
});

describe("createAgentThreadAtoms", () => {
  it.effect("keeps the open agents current without listing them", () =>
    Effect.gen(function* () {
      const harness = yield* makeAtoms();
      const { replies, requests, registry, agents, families, setShell, unlisted } = harness;
      // A cached shell reads nothing.
      setShell(0, [row("root")]);
      const release = families.mountUnlistedRows(
        registry,
        environmentId,
        "agents:open",
        agents.readsAtom(environmentId, null),
      );
      expect(unlisted()).toEqual([]);

      setShell(1, [row("root")]);
      expect(yield* Queue.take(requests)).toEqual({});
      yield* Queue.offer(replies, reply(3, ["a", "b", "c"]));
      yield* harness.untilUnlisted(["a", "b", "c"]);
      expect(harness.listed()).toEqual(["root"]);

      // A shell row replaces its copy, and a removal after the read drops one at once.
      setShell(1, [row("root"), row("a", { parent: "root", createdAt: 9, live: true })]);
      setShell(
        1,
        [row("root"), row("a", { parent: "root", createdAt: 9, live: true })],
        new Map([[ThreadId.make("b"), 4]]),
      );
      expect(unlisted()).toEqual(["c"]);
      expect(yield* Queue.size(requests)).toBe(0);

      // A settlement change re-reads once, after a wait; the last answer shows meanwhile.
      setShell(1, [row("root", { override: "settled" })]);
      setShell(1, [row("root", { override: "active" })]);
      expect(unlisted()).toEqual(["a", "b", "c"]);
      yield* TestClock.adjust("500 millis");
      expect(yield* Queue.take(requests)).toEqual({});
      yield* Queue.offer(replies, reply(6, ["d"]));
      yield* harness.untilUnlisted(["d"]);
      expect(yield* Queue.size(requests)).toBe(0);

      // A new snapshot reads again at once.
      setShell(2, [row("root")]);
      expect(unlisted()).toEqual(["d"]);
      expect(yield* Queue.take(requests)).toEqual({});
      yield* Queue.offer(replies, reply(9, ["e"]));
      yield* harness.untilUnlisted(["e"]);

      release();
      expect(unlisted()).toEqual([]);
    }),
  );

  it.effect("reads settled agents under the named threads, and again when one is removed", () =>
    Effect.gen(function* () {
      const { replies, requests, registry, agents, setShell } = yield* makeAtoms();
      const settledUnder = [ThreadId.make("z"), ThreadId.make("a")];
      const counts = agents.settledCountsAtom([{ environmentId, settledUnder }]);
      registry.mount(counts);
      setShell(1, [row("root")]);
      expect(yield* Queue.take(requests)).toEqual({
        settled: { threadIds: ["a", "z"], perParent: 3 },
      });
      yield* Queue.offer(replies, {
        ...reply(3, ["x"]),
        settledCounts: [{ parentThreadId: ThreadId.make("root"), count: 7 }],
      });
      yield* AtomRegistry.toStream(registry, counts).pipe(
        Stream.filter((all) => all.get(environmentId)?.get(ThreadId.make("root")) === 7),
        Stream.runHead,
      );

      // The shell never held "x", so only its removal says the count changed.
      setShell(1, [row("root")], new Map([[ThreadId.make("x"), 4]]));
      yield* TestClock.adjust("500 millis");
      expect(yield* Queue.take(requests)).toMatchObject({ settled: { perParent: 3 } });
    }),
  );
});

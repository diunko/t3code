// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { LocalAgentCheckpointRef, LocalAgentStore } from "@cursor/sdk";
import { describe, expect, it } from "vite-plus/test";

import { loadCursorSdk, loadCursorSqlite } from "../sdk.ts";
import {
  compactAgent,
  compactAtForkPoint,
  compactedAgentId,
  resolveCutByRun,
  summaryBlob,
  summaryText,
} from "./compact.ts";
import {
  CursorCompactionError,
  type CheckpointState,
  type CompactionRefusal,
  fingerprintAgent,
  inspectAgent,
  listBlobIds,
  platformFor,
  sha256Hex,
} from "./format.ts";

type StoreKind = "jsonl" | "sqlite";

async function fixtureStore(kind: StoreKind) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-cursor-compaction-"));
  const cwd = NodePath.join(root, "ws");
  NodeFS.mkdirSync(cwd);
  const stateRoot = NodePath.join(root, "state");
  const sqlite =
    kind === "sqlite"
      ? await loadCursorSqlite().SqliteLocalAgentStore.open({ workspaceRef: cwd, stateRoot })
      : undefined;
  const store: LocalAgentStore = sqlite ?? new (loadCursorSdk().JsonlLocalAgentStore)(stateRoot);
  return {
    store,
    cwd,
    platform: await platformFor(store, cwd),
    async [Symbol.asyncDispose]() {
      await sqlite?.dispose();
      NodeFS.rmSync(root, { recursive: true, force: true });
    },
  };
}

type Fixture = Awaited<ReturnType<typeof fixtureStore>>;

async function putBlob(store: LocalAgentStore, agentId: string, data: Uint8Array) {
  const blobId = sha256Hex(data);
  await store.checkpoints.create({ agentId, blobId, data });
  return blobId;
}

const json = (value: unknown) => Buffer.from(JSON.stringify(value));

// A protobuf root holding only message ids (field 1) and empty token details (field 5).
function encodeRoot(ids: readonly Uint8Array[]) {
  const field = (no: number, bytes: Uint8Array) =>
    Buffer.concat([Buffer.from([no * 8 + 2, bytes.length]), bytes]);
  return Buffer.concat([...ids.map((id) => field(1, id)), field(5, Buffer.alloc(0))]);
}

async function pointAt(store: LocalAgentStore, agentId: string, rootBlobId: string) {
  const doc = await store.agents.get({ agentId });
  if (doc === null) throw new Error(`no agent ${agentId}`);
  await store.agents.update({
    agent: { ...doc, latestCheckpoint: { schemaVersion: 1, rootBlobId } },
  });
}

/**
 * A source agent written through the SDK's store APIs, shaped like a real one: system and context
 * regenerated every turn, one prompt (with a request id) and reply per turn, a tool call in turn 2,
 * and one finished run per turn whose start checkpoint is the previous turn's latest. `addTurns`
 * continues the conversation.
 */
async function makeSource({ store, cwd, platform }: Fixture, turnCount: number) {
  const sdk = loadCursorSdk();
  const created = await sdk.Agent.create({ local: { cwd, store } });
  const agentId = created.agentId;
  await created[Symbol.asyncDispose]();
  const doc = await store.agents.get({ agentId });
  if (doc?.activeRunId) {
    await store.runs.delete({ filter: { runIds: [doc.activeRunId] } });
    await store.agents.update({ agent: { ...doc, activeRunId: null } });
  }
  const put = (value: unknown) => putBlob(store, agentId, json(value));
  const bootIds = [
    await put({ role: "system", content: "sys 0" }),
    await put({ role: "user", content: "<user_info>0</user_info>" }),
  ];
  await pointAt(
    store,
    agentId,
    await putBlob(store, agentId, encodeRoot(bootIds.map((id) => Buffer.from(id, "hex")))),
  );
  const base = (await platform.checkpointStore.loadLatest(agentId)) as CheckpointState;

  const conversation: string[] = [];
  const turns: Uint8Array[] = [];
  const cuts: number[] = [];
  let previous: LocalAgentCheckpointRef | null = null;
  const addTurn = async (turn: number) => {
    const requestId = `req-${turn}`;
    cuts.push(2 + conversation.length);
    conversation.push(
      await put({
        role: "user",
        content: [{ type: "text", text: `<user_query>\nturn ${turn}\n</user_query>` }],
        providerOptions: { cursor: { requestId } },
      }),
    );
    if (turn === 2) {
      conversation.push(
        await put({
          role: "assistant",
          content: [{ type: "tool-call", toolCallId: "t1", toolName: "Read", args: { path: "a" } }],
        }),
        await put({
          role: "tool",
          content: [{ type: "tool-result", toolCallId: "t1", toolName: "Read", result: "x" }],
        }),
      );
    }
    conversation.push(
      await put({ role: "assistant", content: [{ type: "text", text: `reply ${turn}` }] }),
    );
    turns.push(Buffer.from(await putBlob(store, agentId, json({ turn })), "hex"));
    const state = base.clone();
    state.rootPromptMessagesJson = [
      await put({ role: "system", content: `sys ${turn}` }),
      await put({ role: "user", content: `<user_info>${turn}</user_info>` }),
      ...conversation,
    ].map((id) => Buffer.from(id, "hex"));
    state.turns = [...turns];
    const ref = await platform.checkpointStore.saveCheckpoint(agentId, state);
    const latest: LocalAgentCheckpointRef = { schemaVersion: 1, rootBlobId: ref.blobId };
    await store.runs.create({
      run: {
        runId: `run-${turn}`,
        requestId,
        agentId,
        turnNumber: turn,
        status: "finished",
        createdAt: turn,
        updatedAt: turn,
        startCheckpointRef: previous,
        latestCheckpointRef: latest,
      },
    });
    previous = latest;
  };
  for (let turn = 1; turn <= turnCount; turn++) await addTurn(turn);
  const addTurns = async (count: number) => {
    for (let i = 0; i < count; i++) await addTurn(turns.length + 1);
  };
  return { agentId, cuts, addTurns };
}

async function expectRefusal(promise: Promise<unknown>, reason: CompactionRefusal) {
  const error = await promise.then(
    () => undefined,
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(CursorCompactionError);
  expect((error as CursorCompactionError).reason).toBe(reason);
}

describe("Cursor compaction", () => {
  it.each<StoreKind>(["jsonl", "sqlite"])(
    "%s: compacts at a run, reuses the result on retry, and never writes the source",
    async (kind) => {
      await using fixture = await fixtureStore(kind);
      const { store, platform } = fixture;
      const source = await makeSource(fixture, 4);
      const before = await fingerprintAgent(store, source.agentId);
      const sourceState = await inspectAgent(store, platform, source.agentId);
      const cut = source.cuts[2] ?? -1;

      const heads: string[][] = [];
      const compactAt = (seed: string, summarize: (head: { agentId: string }) => Promise<string>) =>
        compactAtForkPoint({
          store,
          sourceAgentId: source.agentId,
          runId: "run-3",
          headRunId: "run-4",
          seed,
          summarize,
        });
      const recordHead = async (head: { agentId: string }) => {
        heads.push([...(await inspectAgent(store, platform, head.agentId)).messageIds]);
        return "Planted: the answer is FORTY-TWO.";
      };
      const result = await compactAt("thread-1", recordHead);

      expect(result).toEqual({
        agentId: compactedAgentId("thread-1"),
        cut,
        reused: false,
        summary: "Planted: the answer is FORTY-TWO.",
        tokensAfter: expect.any(Number),
      });
      expect(heads).toEqual([sourceState.messageIds.slice(0, cut)]);
      const built = await inspectAgent(store, platform, result.agentId);
      expect(built.messageIds).toEqual([
        ...sourceState.messageIds.slice(0, 2),
        summaryBlob("Planted: the answer is FORTY-TWO.").id,
        ...sourceState.messageIds.slice(cut),
      ]);
      expect(built.state.messageCountAtLastCompaction).toBe(3);
      expect(built.state.turns).toEqual(sourceState.state.turns);
      expect(summaryText(built)).toBe("Planted: the answer is FORTY-TWO.");
      expect(built.doc.activeRunId ?? null).toBeNull();
      expect((await store.runs.list({ filter: { agentIds: [result.agentId] } })).items).toEqual([]);
      const agents = (await store.agents.list()).items.map((agent) => agent.agentId).toSorted();
      expect(agents).toEqual([source.agentId, result.agentId].toSorted());
      expect(await fingerprintAgent(store, source.agentId)).toBe(before);

      // The source moves on; the fork point's snapshot still gives the same result.
      await source.addTurns(2);
      const retry = await compactAt("thread-1", () =>
        Promise.reject(new Error("a verified result needs no summary")),
      );
      expect(retry).toEqual({ ...result, reused: true });
      const rebuilt = await compactAt("thread-1-rebuilt", recordHead);
      expect(heads).toEqual([0, 1].map(() => sourceState.messageIds.slice(0, cut)));
      const rebuiltAgent = await inspectAgent(store, platform, rebuilt.agentId);
      expect(rebuiltAgent.messageIds).toEqual(built.messageIds);
      expect(rebuiltAgent.doc.latestCheckpoint).toEqual(built.doc.latestCheckpoint);
      expect(rebuilt.tokensAfter).toBe(result.tokensAfter);
    },
  );

  it("copies every blob across pages and refuses a listing that repeats a page", async () => {
    await using fixture = await fixtureStore("jsonl");
    const { store } = fixture;
    const source = await makeSource(fixture, 12);
    const sourceBlobs = await listBlobIds(store, source.agentId);
    expect(sourceBlobs.length).toBeGreaterThan(50);

    const result = await compactAgent({
      store,
      sourceAgentId: source.agentId,
      runId: "run-10",
      headRunId: "run-12",
      seed: "big",
      summarize: async () => "summary",
    });
    const copied = new Set(await listBlobIds(store, result.agentId));
    expect(sourceBlobs.filter((id) => !copied.has(id))).toEqual([]);
    // Plus the summary message and the new root.
    expect(copied.size).toBe(sourceBlobs.length + 2);

    const checkpoints = store.checkpoints;
    const ignoresCursor: LocalAgentStore = {
      agents: store.agents,
      runs: store.runs,
      runEvents: store.runEvents,
      checkpoints: {
        get: (input) => checkpoints.get(input),
        create: (input) => checkpoints.create(input),
        update: (input) => checkpoints.update(input),
        delete: (input) => checkpoints.delete(input),
        list: (input) => checkpoints.list({ filter: { agentIds: input?.filter?.agentIds ?? [] } }),
      },
    };
    await expectRefusal(listBlobIds(ignoresCursor, source.agentId), "repeated-page");
  });

  type Edit = (fixture: Fixture, agentId: string) => Promise<unknown>;
  const latestIds = async ({ store, platform }: Fixture, agentId: string) =>
    (await inspectAgent(store, platform, agentId)).messageIds;
  const saveWith = async (
    { platform }: Fixture,
    agentId: string,
    change: (state: CheckpointState) => void,
  ) => {
    const state = (await platform.checkpointStore.loadLatest(agentId)) as CheckpointState;
    change(state);
    await platform.checkpointStore.saveCheckpoint(agentId, state);
  };

  it.each<[string, CompactionRefusal, Edit]>([
    [
      "a checkpoint schema other than 1",
      "unsupported-schema",
      async ({ store }, agentId) => {
        const doc = await store.agents.get({ agentId });
        const latestCheckpoint = { schemaVersion: 2, rootBlobId: "" } as unknown;
        await store.agents.update({
          agent: { ...doc!, latestCheckpoint: latestCheckpoint as LocalAgentCheckpointRef },
        });
      },
    ],
    [
      "a message id that isn't 32 bytes",
      "unexpected-state",
      async ({ store }, agentId) =>
        pointAt(store, agentId, await putBlob(store, agentId, encodeRoot([Buffer.alloc(31)]))),
    ],
    [
      "a missing message blob",
      "blob-missing",
      async (fixture, agentId) => {
        const id = (await latestIds(fixture, agentId))[3] ?? "";
        await fixture.store.checkpoints.delete({ filter: { agentIds: [agentId], blobIds: [id] } });
      },
    ],
    [
      "a message blob whose bytes don't hash to its id",
      "blob-hash-mismatch",
      async (fixture, agentId) => {
        const blobId = (await latestIds(fixture, agentId))[3] ?? "";
        await fixture.store.checkpoints.update({
          agentId,
          blobId,
          data: json({ role: "user", content: "x" }),
        });
      },
    ],
    [
      "a message that isn't JSON",
      "unexpected-message",
      async (fixture, agentId) => {
        const id = await putBlob(fixture.store, agentId, Buffer.from("not json"));
        await saveWith(fixture, agentId, (state) => {
          state.rootPromptMessagesJson.push(Buffer.from(id, "hex"));
        });
      },
    ],
    [
      "a message of an unknown shape",
      "unexpected-message",
      async (fixture, agentId) => {
        const id = await putBlob(fixture.store, agentId, json({ role: "robot", content: "beep" }));
        await saveWith(fixture, agentId, (state) => {
          state.rootPromptMessagesJson.push(Buffer.from(id, "hex"));
        });
      },
    ],
  ])("format check refuses %s", async (_, reason, edit) => {
    await using fixture = await fixtureStore("jsonl");
    const source = await makeSource(fixture, 2);
    await edit(fixture, source.agentId);
    await expectRefusal(inspectAgent(fixture.store, fixture.platform, source.agentId), reason);
  });

  it.each<[string, string, CompactionRefusal, Edit]>([
    ["an unknown run", "run-9", "run-not-found", async () => undefined],
    [
      "the first run, which has no start checkpoint",
      "run-1",
      "no-start-checkpoint",
      async () => undefined,
    ],
    [
      "a run whose request id isn't on the prompt at the cut",
      "run-3",
      "request-id-mismatch",
      async ({ store }, agentId) => {
        const run = await store.runs.get({ agentId, runId: "run-3" });
        await store.runs.update({ run: { ...run!, requestId: "req-other" } });
      },
    ],
    [
      "a conversation rewritten before the cut",
      "run-3",
      "prefix-mismatch",
      async (fixture, agentId) => {
        const id = await putBlob(
          fixture.store,
          agentId,
          json({ role: "assistant", content: "edited" }),
        );
        await saveWith(fixture, agentId, (state) => {
          state.rootPromptMessagesJson[3] = Buffer.from(id, "hex");
        });
      },
    ],
    [
      "a cut inside an earlier summary",
      "run-3",
      "cut-inside-summary",
      async (fixture, agentId) =>
        saveWith(fixture, agentId, (state) => {
          state.messageCountAtLastCompaction = 9;
        }),
    ],
  ])("cut resolution refuses %s", async (_, runId, reason, edit) => {
    await using fixture = await fixtureStore("jsonl");
    const { store, platform } = fixture;
    const source = await makeSource(fixture, 4);
    expect(
      await resolveCutByRun(store, await inspectAgent(store, platform, source.agentId), "run-3"),
    ).toBe(source.cuts[2]);
    await edit(fixture, source.agentId);
    await expectRefusal(
      resolveCutByRun(store, await inspectAgent(store, platform, source.agentId), runId),
      reason,
    );
  });

  it.each<[string, string, CompactionRefusal, Edit]>([
    ["a chosen run after the fork point", "run-4", "run-after-fork-point", async () => undefined],
    [
      "a fork-point run with no end checkpoint",
      "run-3",
      "no-fork-point-checkpoint",
      async ({ store }, agentId) => {
        const run = await store.runs.get({ agentId, runId: "run-3" });
        await store.runs.update({ run: { ...run!, latestCheckpointRef: null } });
      },
    ],
    [
      "a fork-point checkpoint whose root is gone",
      "run-3",
      "no-fork-point-checkpoint",
      async ({ store }, agentId) => {
        const run = await store.runs.get({ agentId, runId: "run-3" });
        const blobId = run?.latestCheckpointRef?.rootBlobId ?? "";
        await store.checkpoints.delete({ filter: { agentIds: [agentId], blobIds: [blobId] } });
      },
    ],
    [
      "a deleted source agent",
      "run-3",
      "agent-not-found",
      async ({ store }, agentId) => store.agents.delete({ filter: { agentIds: [agentId] } }),
    ],
  ])("compaction at run-3 refuses %s", async (_, runId, reason, edit) => {
    await using fixture = await fixtureStore("jsonl");
    const source = await makeSource(fixture, 4);
    await edit(fixture, source.agentId);
    await expectRefusal(
      compactAgent({
        store: fixture.store,
        sourceAgentId: source.agentId,
        runId,
        headRunId: "run-3",
        seed: "refused",
        summarize: () => Promise.reject(new Error("refused before summarizing")),
      }),
      reason,
    );
  });
});

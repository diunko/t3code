// @effect-diagnostics globalDate:off -- A plain async SDK wrapper; store row timestamps are wall-clock.
import type { CursorAgentPlatform, LocalAgentStore } from "@cursor/sdk";

import { loadCursorSdk } from "../sdk.ts";
import {
  SUMMARY_PREFIX,
  decodeLike,
  fingerprintAgent,
  hex,
  inspectAgent,
  listBlobIds,
  messageText,
  platformFor,
  readBlob,
  refuse,
  sha256Hex,
  type InspectedAgent,
} from "./format.ts";

/** A temporary agent holding only the messages before the cut. Summarizers may resume and send to it. */
export interface HeadAgent {
  readonly agentId: string;
  readonly cwd: string;
  readonly store: LocalAgentStore;
}

export type Summarizer = (head: HeadAgent) => Promise<string>;

export interface CompactInput {
  readonly store: LocalAgentStore;
  readonly sourceAgentId: string;
  /** The run whose prompt is the first kept message. */
  readonly runId: string;
  /** The fork point: the kept part ends where this run left the source. */
  readonly headRunId: string;
  /** Names the new agent: the same seed gives the same agent id, so a retry finds an earlier result. */
  readonly seed: string;
  readonly summarize: Summarizer;
}

export interface CompactResult {
  readonly agentId: string;
  readonly cut: number;
  readonly reused: boolean;
}

/** Deterministic `agent-<uuid>` id for a seed. */
export function compactedAgentId(seed: string): string {
  const h = sha256Hex(Buffer.from(`t3-cursor-compaction\0${seed}`));
  const variant = ((Number.parseInt(h[16] ?? "0", 16) & 0x3) | 0x8).toString(16);
  return `agent-${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * The source as the fork point's run left it. Cursor state is content-addressed and append-only,
 * so that root stays readable however far the source has moved on since.
 */
async function inspectForkPoint(
  store: LocalAgentStore,
  platform: CursorAgentPlatform,
  sourceAgentId: string,
  headRunId: string,
): Promise<InspectedAgent> {
  const run = await store.runs.get({ agentId: sourceAgentId, runId: headRunId });
  if (run === null) throw refuse("run-not-found", `${sourceAgentId} has no run ${headRunId}`);
  const ref = run.latestCheckpointRef;
  const root = ref
    ? await store.checkpoints.get({ agentId: sourceAgentId, blobId: ref.rootBlobId })
    : null;
  if (!ref || root === null) {
    throw refuse("no-fork-point-checkpoint", `run ${headRunId} has no saved end state`);
  }
  if (ref.schemaVersion !== 1) {
    throw refuse("unsupported-schema", `run ${headRunId} end checkpoint schema is not 1`);
  }
  return inspectAgent(store, platform, sourceAgentId, ref.rootBlobId);
}

/**
 * The cut index of a run's prompt in `base`, the state the fork keeps: the message count of the
 * run's start checkpoint, confirmed by the prompt's request id and an unchanged prefix.
 */
export async function resolveCutByRun(
  store: LocalAgentStore,
  base: InspectedAgent,
  runId: string,
): Promise<number> {
  const agentId = base.doc.agentId;
  const run = await store.runs.get({ agentId, runId });
  if (run === null) throw refuse("run-not-found", `${agentId} has no run ${runId}`);
  const ref = run.startCheckpointRef;
  if (!ref) throw refuse("no-start-checkpoint", `run ${runId} has no start checkpoint`);
  if (ref.schemaVersion !== 1) {
    throw refuse("unsupported-schema", `run ${runId} start checkpoint schema is not 1`);
  }
  const start = decodeLike(
    base.state,
    await readBlob(store, agentId, ref.rootBlobId),
    `run ${runId} start checkpoint`,
  );
  const startIds = start.rootPromptMessagesJson.map(hex);
  const cut = startIds.length;
  if (cut <= 2) throw refuse("nothing-to-summarize", `run ${runId} starts the conversation`);
  if (cut >= base.messageIds.length) {
    throw refuse("run-after-fork-point", `run ${runId} came after the fork point`);
  }
  const prompt = base.messages[cut];
  if (
    !run.requestId ||
    prompt?.role !== "user" ||
    prompt.providerOptions?.cursor?.["requestId"] !== run.requestId
  ) {
    throw refuse("request-id-mismatch", `message ${cut} is not run ${runId}'s prompt`);
  }
  // System and context (0-1) are regenerated every turn; everything after them must be unchanged.
  for (let i = 2; i < cut; i++) {
    if (startIds[i] !== base.messageIds[i]) {
      throw refuse("prefix-mismatch", `message ${i} changed since run ${runId} started`);
    }
  }
  if (cut < (base.state.messageCountAtLastCompaction ?? 0)) {
    throw refuse("cut-inside-summary", `message ${cut} is inside an earlier summary`);
  }
  return cut;
}

export function summaryBlob(text: string) {
  const data = Buffer.from(
    JSON.stringify({
      role: "user",
      content: [{ type: "text", text: `${SUMMARY_PREFIX}${text}` }],
      providerOptions: { cursor: { isSummary: true } },
    }),
  );
  return { id: sha256Hex(data), data };
}

const isSummaryMessage = (source: InspectedAgent, index: number) => {
  const message = source.messages[index];
  return (
    message?.role === "user" &&
    message.providerOptions?.cursor?.["isSummary"] === true &&
    messageText(message).startsWith(SUMMARY_PREFIX)
  );
};

/** The text of an agent's summary message, without Cursor's wrapper. */
export function summaryText(agent: InspectedAgent): string | undefined {
  const index = agent.messages.findIndex((_, i) => isSummaryMessage(agent, i));
  const message = agent.messages[index];
  if (message === undefined) return undefined;
  const text = typeof message.content === "string" ? [message.content] : [];
  if (typeof message.content !== "string") {
    for (const part of message.content) if (part.text !== undefined) text.push(part.text);
  }
  // Cursor appends the mode reminder as a later part; the summary is the part with the wrapper.
  return text.find((part) => part.startsWith(SUMMARY_PREFIX))?.slice(SUMMARY_PREFIX.length);
}

// Agent.create records a queued run, so an agent closed without a send stays busy until cleared.
async function clearActiveRun(store: LocalAgentStore, agentId: string) {
  const doc = await store.agents.get({ agentId });
  if (!doc?.activeRunId) return;
  const run = await store.runs.get({ agentId, runId: doc.activeRunId });
  if (run?.status === "queued") {
    await store.runs.delete({ filter: { runIds: [run.runId] } });
  } else if (run?.status === "running") {
    await store.runs.update({ run: { ...run, status: "cancelled", updatedAt: Date.now() } });
  }
  await store.agents.update({
    agent: { ...doc, activeRunId: null, status: "idle", updatedAt: Date.now() },
  });
}

async function removeAgent(store: LocalAgentStore, platform: CursorAgentPlatform, agentId: string) {
  if ((await store.agents.get({ agentId })) === null) return;
  await clearActiveRun(store, agentId);
  await platform.deleteAgent(agentId);
}

async function buildAgent(input: {
  readonly store: LocalAgentStore;
  readonly platform: CursorAgentPlatform;
  readonly source: InspectedAgent;
  readonly agentId: string;
  readonly messageIds: readonly string[];
  readonly extraBlobs?: ReadonlyArray<{ readonly id: string; readonly data: Uint8Array }>;
  readonly messageCountAtLastCompaction?: number;
}) {
  const { store, platform, source, agentId } = input;
  const created = await loadCursorSdk().Agent.create({
    agentId,
    ...(source.doc.name ? { name: source.doc.name } : {}),
    local: { cwd: source.doc.cwd, store },
  });
  await created[Symbol.asyncDispose]();
  await clearActiveRun(store, agentId);
  // Blobs are stored per agent; content addressing makes the copy keep every id.
  for (const blobId of await listBlobIds(store, source.doc.agentId)) {
    const data = await readBlob(store, source.doc.agentId, blobId);
    await store.checkpoints.create({ agentId, blobId, data });
  }
  for (const blob of input.extraBlobs ?? []) {
    await store.checkpoints.create({ agentId, blobId: blob.id, data: blob.data });
  }
  const state = source.state.clone();
  state.rootPromptMessagesJson = input.messageIds.map((id) => Buffer.from(id, "hex"));
  if (input.messageCountAtLastCompaction !== undefined) {
    state.messageCountAtLastCompaction = input.messageCountAtLastCompaction;
  }
  // Also points the agent's latestCheckpoint at the new root.
  await platform.checkpointStore.saveCheckpoint(agentId, state);
}

/** Refuses unless `agentId` is `source` compacted at `cut`: system, context, a summary, the kept messages. */
async function verifyCompacted(
  store: LocalAgentStore,
  platform: CursorAgentPlatform,
  source: InspectedAgent,
  cut: number,
  agentId: string,
): Promise<InspectedAgent> {
  const built = await inspectAgent(store, platform, agentId);
  const expected = [source.messageIds[0], source.messageIds[1], undefined]
    .concat(source.messageIds.slice(cut))
    .map((id, i) => id ?? built.messageIds[i]);
  const problem = built.doc.activeRunId
    ? "it has an active run"
    : built.messageIds.join() !== expected.join()
      ? "its messages are not system, context, summary and the kept messages"
      : !isSummaryMessage(built, 2)
        ? "message 2 is not a summary"
        : built.state.messageCountAtLastCompaction !== 3
          ? "messageCountAtLastCompaction is not 3"
          : built.state.turns.map(hex).join() !== source.state.turns.map(hex).join()
            ? "its turns differ from the source's"
            : undefined;
  if (problem !== undefined) throw refuse("verification-failed", `${agentId}: ${problem}`);
  return built;
}

/**
 * Creates a new agent holding `sourceAgentId`'s conversation as `headRunId` left it, compacted up
 * to `runId`'s prompt: a summary of everything before it, then every message from it to the fork
 * point, unchanged. Later turns on the source don't change the result. Only new agents are
 * written. A verified agent from an earlier call with the same seed is returned as is.
 */
export async function compactAgent(input: CompactInput): Promise<CompactResult> {
  const { store, sourceAgentId, runId, headRunId, seed } = input;
  const before = await fingerprintAgent(store, sourceAgentId);
  const sourceDoc = await store.agents.get({ agentId: sourceAgentId });
  if (sourceDoc === null) throw refuse("agent-not-found", `no agent ${sourceAgentId}`);
  if (sourceDoc.activeRunId) {
    const active = await store.runs.get({ agentId: sourceAgentId, runId: sourceDoc.activeRunId });
    if (active?.status === "running") throw refuse("source-busy", `${sourceAgentId} is running`);
  }
  const platform = await platformFor(store, sourceDoc.cwd);
  const base = await inspectForkPoint(store, platform, sourceAgentId, headRunId);
  const cut = await resolveCutByRun(store, base, runId);

  const agentId = compactedAgentId(seed);
  if ((await store.agents.get({ agentId })) !== null) {
    const reused = await verifyCompacted(store, platform, base, cut, agentId).then(
      () => true,
      () => false,
    );
    if (reused) return { agentId, cut, reused };
    await removeAgent(store, platform, agentId);
  }

  const headId = compactedAgentId(`${seed}\0head`);
  await removeAgent(store, platform, headId);
  let summary: string;
  try {
    await buildAgent({
      store,
      platform,
      source: base,
      agentId: headId,
      messageIds: base.messageIds.slice(0, cut),
    });
    summary = (await input.summarize({ agentId: headId, cwd: sourceDoc.cwd, store })).trim();
  } finally {
    await removeAgent(store, platform, headId);
  }
  if (!summary) throw refuse("summary-missing", "the summarizer returned no text");

  const blob = summaryBlob(summary);
  try {
    await buildAgent({
      store,
      platform,
      source: base,
      agentId,
      messageIds: [...base.messageIds.slice(0, 2), blob.id, ...base.messageIds.slice(cut)],
      extraBlobs: [blob],
      messageCountAtLastCompaction: 3,
    });
    await verifyCompacted(store, platform, base, cut, agentId);
    if ((await fingerprintAgent(store, sourceAgentId)) !== before) {
      throw refuse("source-changed", `${sourceAgentId} changed while compacting`);
    }
  } catch (cause) {
    await removeAgent(store, platform, agentId);
    throw cause;
  }
  return { agentId, cut, reused: false };
}

export interface CompactAtForkPointResult extends CompactResult {
  readonly summary: string;
  /** An estimate: the fork point's context size, scaled by the share of message bytes kept. */
  readonly tokensAfter: number | undefined;
}

async function messageBytes(store: LocalAgentStore, agentId: string, ids: readonly string[]) {
  let total = 0;
  for (const id of ids) total += (await readBlob(store, agentId, id)).length;
  return total;
}

/** `compactAgent`, plus the summary read back from the built agent and its estimated size. */
export async function compactAtForkPoint(input: CompactInput): Promise<CompactAtForkPointResult> {
  const { store, sourceAgentId, headRunId } = input;
  const result = await compactAgent(input);
  const doc = await store.agents.get({ agentId: sourceAgentId });
  if (doc === null) throw refuse("agent-not-found", `no agent ${sourceAgentId}`);
  const platform = await platformFor(store, doc.cwd);
  const base = await inspectForkPoint(store, platform, sourceAgentId, headRunId);
  const built = await inspectAgent(store, platform, result.agentId);
  const summary = summaryText(built);
  if (summary === undefined) {
    throw refuse("verification-failed", `${result.agentId} has no summary message`);
  }
  const before = await messageBytes(store, sourceAgentId, base.messageIds);
  const after = await messageBytes(store, result.agentId, built.messageIds);
  const used = base.state.tokenDetails.usedTokens;
  const tokensAfter = used > 0 && before > 0 ? (used * after) / before : after / 4;
  return { ...result, summary, tokensAfter: Math.round(tokensAfter) || undefined };
}

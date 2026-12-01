// @effect-diagnostics nodeBuiltinImport:off -- A plain async wrapper over the SDK's store; hashing is local and synchronous.
import * as NodeCrypto from "node:crypto";

import type { CursorAgentPlatform, LocalAgentDocument, LocalAgentStore } from "@cursor/sdk";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { loadCursorSdk } from "../sdk.ts";

const CompactionRefusal = Schema.Literals([
  "agent-not-found",
  "unsupported-schema",
  "unexpected-state",
  "unexpected-message",
  "blob-missing",
  "blob-hash-mismatch",
  "source-busy",
  "run-not-found",
  "no-fork-point-checkpoint",
  "run-after-fork-point",
  "no-start-checkpoint",
  "request-id-mismatch",
  "prefix-mismatch",
  "nothing-to-summarize",
  "cut-inside-summary",
  "repeated-page",
  "summarizer-failed",
  "summary-missing",
  "verification-failed",
  "source-changed",
]);
export type CompactionRefusal = typeof CompactionRefusal.Type;

export class CursorCompactionError extends Schema.TaggedError<CursorCompactionError>()(
  "CursorCompactionError",
  {
    reason: CompactionRefusal,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Cursor compaction refused (${this.reason}): ${this.detail}`;
  }
}

export const refuse = (reason: CompactionRefusal, detail: string) =>
  new CursorCompactionError({ reason, detail });

export const SUMMARY_PREFIX = "[Previous conversation summary]: Summary:\n";

const CursorMessage = Schema.Struct({
  role: Schema.Literals(["system", "user", "assistant", "tool"]),
  content: Schema.Union([
    Schema.String,
    Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) })),
  ]),
  providerOptions: Schema.optionalKey(
    Schema.Struct({ cursor: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)) }),
  ),
});
export type CursorMessage = typeof CursorMessage.Type;
const decodeMessage = Schema.decodeUnknownOption(CursorMessage);

/** The fields of the SDK's decoded checkpoint root (typed `unknown` publicly) this module relies on. */
export interface CheckpointState {
  rootPromptMessagesJson: Uint8Array[];
  turns: Uint8Array[];
  messageCountAtLastCompaction?: number | undefined;
  readonly tokenDetails: { readonly usedTokens: number };
  clone(): CheckpointState;
  toBinary(): Uint8Array;
}

export interface InspectedAgent {
  readonly doc: LocalAgentDocument;
  readonly state: CheckpointState;
  readonly messageIds: readonly string[];
  readonly messages: readonly CursorMessage[];
}

export const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
export const sha256Hex = (data: Uint8Array) =>
  NodeCrypto.createHash("sha256").update(data).digest("hex");

const isIdList = (value: unknown, size?: number): value is Uint8Array[] =>
  Array.isArray(value) &&
  value.every((id) => id instanceof Uint8Array && (size === undefined || id.length === size));

function asCheckpointState(value: unknown, where: string): CheckpointState {
  const field = (name: string): unknown =>
    typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
  const tokenDetails = field("tokenDetails");
  const mcalc = field("messageCountAtLastCompaction");
  const problem = !isIdList(field("rootPromptMessagesJson"), 32)
    ? "rootPromptMessagesJson is not a list of 32-byte ids"
    : !isIdList(field("turns"))
      ? "turns is not a list of ids"
      : mcalc !== undefined && typeof mcalc !== "number"
        ? "messageCountAtLastCompaction is not a number"
        : typeof tokenDetails !== "object" ||
            tokenDetails === null ||
            typeof Reflect.get(tokenDetails, "usedTokens") !== "number"
          ? "tokenDetails.usedTokens is missing"
          : typeof field("clone") !== "function" || typeof field("toBinary") !== "function"
            ? "the state cannot be cloned or encoded"
            : undefined;
  if (problem !== undefined) throw refuse("unexpected-state", `${where}: ${problem}`);
  return value as CheckpointState;
}

/** Decodes another root of the same format, using the loaded state's own protobuf class. */
export function decodeLike(state: CheckpointState, bytes: Uint8Array, where: string) {
  const ctor: unknown = Reflect.get(state, "constructor");
  const fromBinary: unknown = typeof ctor === "function" ? Reflect.get(ctor, "fromBinary") : null;
  if (typeof fromBinary !== "function") {
    throw refuse("unexpected-state", `${where}: the state class has no fromBinary`);
  }
  return asCheckpointState(Reflect.apply(fromBinary, ctor, [bytes]), where);
}

export async function readBlob(store: LocalAgentStore, agentId: string, blobId: string) {
  const data = await store.checkpoints.get({ agentId, blobId });
  if (data === null) throw refuse("blob-missing", `${agentId} has no blob ${blobId}`);
  if (sha256Hex(data) !== blobId) {
    throw refuse("blob-hash-mismatch", `${agentId} blob ${blobId} is not sha256 of its data`);
  }
  return data;
}

function parseMessage(data: Uint8Array, where: string): CursorMessage {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(data).toString("utf8"));
  } catch {
    throw refuse("unexpected-message", `${where} is not JSON`);
  }
  return Option.getOrThrowWith(decodeMessage(json), () =>
    refuse("unexpected-message", `${where} is not a known message shape`),
  );
}

export const messageText = (message: CursorMessage) =>
  typeof message.content === "string"
    ? message.content
    : message.content.map((part) => part.text ?? "").join("\n");

export const platformFor = (store: LocalAgentStore, workspaceRef: string) =>
  loadCursorSdk().createAgentPlatform({ localStore: store, workspaceRef });

/** Every item of a paged store listing; refuses when the store hands back a page it already gave. */
async function listAll<T>(
  page: (cursor: string | undefined) => Promise<{
    readonly items: readonly T[];
    readonly nextCursor?: string;
  }>,
  key: (item: T) => string,
): Promise<T[]> {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const result = await page(cursor);
    for (const item of result.items) {
      if (seen.has(key(item))) throw refuse("repeated-page", "a store listing repeated an item");
      seen.add(key(item));
      items.push(item);
    }
    if (result.nextCursor !== undefined && result.nextCursor === cursor) {
      throw refuse("repeated-page", "a store listing returned the same cursor twice");
    }
    cursor = result.nextCursor;
  } while (cursor);
  return items;
}

export const listBlobIds = (store: LocalAgentStore, agentId: string) =>
  listAll(
    // The cursor goes inside the filter; beside it, it is ignored and page 1 repeats forever.
    (cursor) =>
      store.checkpoints.list({
        filter: { agentIds: [agentId], ...(cursor === undefined ? {} : { cursor }) },
      }),
    (id) => id,
  );

/**
 * Loads an agent's latest checkpoint, or the earlier root `rootBlobId` when given, and every message
 * it sends to the model, refusing anything that doesn't match the format this module was written
 * against.
 */
export async function inspectAgent(
  store: LocalAgentStore,
  platform: CursorAgentPlatform,
  agentId: string,
  rootBlobId?: string,
): Promise<InspectedAgent> {
  const doc = await store.agents.get({ agentId });
  if (doc === null) throw refuse("agent-not-found", `no agent ${agentId}`);
  if (doc.latestCheckpoint?.schemaVersion !== 1) {
    throw refuse("unsupported-schema", `${agentId} checkpoint schema is not 1`);
  }
  const latest = asCheckpointState(await platform.checkpointStore.loadLatest(agentId), agentId);
  const state =
    rootBlobId === undefined
      ? latest
      : decodeLike(
          latest,
          await readBlob(store, agentId, rootBlobId),
          `${agentId} checkpoint ${rootBlobId}`,
        );
  const messageIds = state.rootPromptMessagesJson.map(hex);
  const messages: CursorMessage[] = [];
  for (const id of messageIds) {
    messages.push(parseMessage(await readBlob(store, agentId, id), `${agentId} message ${id}`));
  }
  if (messages[0]?.role !== "system" || messages[1]?.role !== "user") {
    throw refuse("unexpected-state", `${agentId} does not start with system and context messages`);
  }
  return { doc, state, messageIds, messages };
}

/** A digest of an agent's document, runs and blob ids, to prove it was left untouched. */
export async function fingerprintAgent(store: LocalAgentStore, agentId: string) {
  const runs = await listAll(
    (cursor) =>
      store.runs.list({
        filter: { agentIds: [agentId], ...(cursor === undefined ? {} : { cursor }) },
      }),
    (run) => run.runId,
  );
  const blobIds = (await listBlobIds(store, agentId)).toSorted();
  const doc = await store.agents.get({ agentId });
  return sha256Hex(Buffer.from(JSON.stringify({ doc, runs, blobIds })));
}

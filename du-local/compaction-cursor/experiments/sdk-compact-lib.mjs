// Helpers for building agents from another agent's state through the Cursor SDK's public store APIs.
import { sdk } from "./sdk-common.mjs";
import { createHash } from "node:crypto";

export const openStore = (stateDir) => new sdk.JsonlLocalAgentStore(stateDir);
export const platformFor = (store, cwd) => sdk.createAgentPlatform({ localStore: store, workspaceRef: cwd });
export const hex = (b) => Buffer.from(b).toString("hex");

export async function messageText(blobStore, id) {
  const json = JSON.parse(Buffer.from(await blobStore.getBlob(undefined, id)).toString("utf8"));
  return { json, text: Array.isArray(json.content) ? json.content.map((p) => p.text ?? "").join("\n") : String(json.content) };
}

export async function copyBlobs(store, fromAgentId, toBlobStore) {
  let copied = 0;
  const seen = new Set();
  for (let cursor; ; ) {
    // cursor and limit belong inside the filter; outside it they are silently ignored.
    const page = await store.checkpoints.list({ filter: { agentIds: [fromAgentId], limit: 500, ...(cursor ? { cursor } : {}) } });
    if (page.items.length > 0 && seen.has(page.items[0])) throw new Error("checkpoint listing repeated a page");
    for (const blobId of page.items) {
      seen.add(blobId);
      await toBlobStore.setBlob(undefined, Buffer.from(blobId, "hex"), await store.checkpoints.get({ agentId: fromAgentId, blobId }));
      copied++;
    }
    cursor = page.nextCursor;
    if (!cursor) return copied;
  }
}

/** Index of the user prompt whose <user_query> contains `needle`; -1 if none or ambiguous. */
export async function findPrompt(blobStore, ids, needle) {
  const hits = [];
  for (let i = 0; i < ids.length; i++) {
    const { json, text } = await messageText(blobStore, ids[i]);
    if (json.role === "user" && text.includes("<user_query>") && text.includes(needle)) hits.push(i);
  }
  return hits.length === 1 ? hits[0] : -1;
}

export function summaryBlob(text) {
  const data = Buffer.from(JSON.stringify({
    role: "user",
    content: [{ type: "text", text: `[Previous conversation summary]: Summary:\n${text}` }],
    providerOptions: { cursor: { isSummary: true } },
  }), "utf8");
  return { id: createHash("sha256").update(data).digest(), data };
}

/** Agent.create records a queued run; closing without a send leaves the agent busy. Create an idle shell. */
export async function createIdleAgent({ store, cwd, model }) {
  const agent = await sdk.Agent.create({ mode: "agent", model, local: { cwd, store, settingSources: [], autoReview: false } });
  const agentId = agent.agentId;
  await agent[Symbol.asyncDispose]();
  const doc = await store.agents.get({ agentId });
  await store.agents.update({ agent: { ...doc, activeRunId: null, status: "idle" } });
  return agentId;
}

/**
 * New agent whose messages are `messagesFor(sourceIds)`; all source blobs are copied, extra blobs added,
 * turns kept. Returns the new agent id. Nothing is sent, so no run is started in this process.
 */
export async function buildAgent({ store, platform, cwd, model, sourceId, messagesFor, extraBlobs = [], messageCountAtLastCompaction }) {
  const cs = platform.checkpointStore;
  const sourceState = await cs.loadLatest(sourceId);
  const agentId = await createIdleAgent({ store, cwd, model });
  const blobs = await cs.getBlobStore(agentId);
  await copyBlobs(store, sourceId, blobs);
  for (const b of extraBlobs) await blobs.setBlob(undefined, b.id, b.data);
  const state = sourceState.clone();
  state.rootPromptMessagesJson = messagesFor(sourceState.rootPromptMessagesJson);
  if (messageCountAtLastCompaction !== undefined) state.messageCountAtLastCompaction = messageCountAtLastCompaction;
  await cs.saveCheckpoint(agentId, state);
  return agentId;
}

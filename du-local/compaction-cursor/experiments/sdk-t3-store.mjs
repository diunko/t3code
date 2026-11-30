// Inspect a COPY of T3's Cursor SDK store (SQLite): runs, their checkpoints, and message counts.
import { sdk } from "./sdk-common.mjs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const [stateRoot, workspaceRef, agentId] = process.argv.slice(2);
const req = createRequire("/Users/dimaunk/dvl/pingdotgg/t3code/packages/provider-cursor/");
const sqlite = await import(pathToFileURL(req.resolve("@cursor/sdk").replace(/dist\/cjs\/index\.js$/, "dist/esm/sqlite.js")).href);
const store = await sqlite.SqliteLocalAgentStore.open({ workspaceRef, stateRoot });
const platform = await sdk.createAgentPlatform({ localStore: store, workspaceRef });
const cs = platform.checkpointStore;
const blobs = await cs.getBlobStore(agentId);
const hex = (b) => Buffer.from(b).toString("hex");
async function describe(rootBlobId) {
  const raw = await store.checkpoints.get({ agentId, blobId: rootBlobId });
  return raw ? `root ${rootBlobId.slice(0, 8)} (${raw.length} bytes)` : "missing";
}
const runs = await store.runs.list({ filter: { agentIds: [agentId] } });
for (const r of runs.items) console.log(r.runId.slice(0, 16), r.status, "turn", r.turnNumber, "start:", r.startCheckpointRef?.rootBlobId?.slice(0, 8), "latest:", r.latestCheckpointRef?.rootBlobId?.slice(0, 8));
const state = await cs.loadLatest(agentId);
console.log("latest messages:", state.rootPromptMessagesJson.length, "turns:", state.turns.length, "messageCountAtLastCompaction:", state.messageCountAtLastCompaction);
for (const id of state.rootPromptMessagesJson) {
  const j = JSON.parse(Buffer.from(await blobs.getBlob(undefined, id)).toString());
  const t = Array.isArray(j.content) ? j.content.map((p) => p.text ?? p.type).join(" | ") : j.content;
  console.log("  ", hex(id).slice(0, 8), j.role, JSON.stringify(j.providerOptions?.cursor ?? {}).slice(0, 70), String(t).replace(/\s+/g, " ").slice(-90));
}
await store.dispose?.();

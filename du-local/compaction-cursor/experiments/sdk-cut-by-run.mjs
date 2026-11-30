// Verify: a run's start checkpoint = the conversation before that run's prompt (on a COPY of T3's store).
import { sdk } from "./sdk-common.mjs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const [stateRoot, workspaceRef, agentId] = process.argv.slice(2);
const req = createRequire("/Users/dimaunk/dvl/pingdotgg/t3code/packages/provider-cursor/");
const sqlite = await import(pathToFileURL(req.resolve("@cursor/sdk").replace(/dist\/cjs\/index\.js$/, "dist/esm/sqlite.js")).href);
const store = await sqlite.SqliteLocalAgentStore.open({ workspaceRef, stateRoot });
const cs = (await sdk.createAgentPlatform({ localStore: store, workspaceRef })).checkpointStore;
const latest = await cs.loadLatest(agentId);
const Root = latest.constructor;
const hex = (b) => Buffer.from(b).toString("hex");
const latestIds = latest.rootPromptMessagesJson.map(hex);
const runs = (await store.runs.list({ filter: { agentIds: [agentId] } })).items;
for (const r of runs) {
  const start = r.startCheckpointRef?.rootBlobId;
  if (!start) { console.log(r.runId.slice(0, 16), r.status, "no start checkpoint"); continue; }
  const bytes = await store.checkpoints.get({ agentId, blobId: start });
  const s = Root.fromBinary(bytes);
  const ids = s.rootPromptMessagesJson.map(hex);
  const prefixMatches = ids.map((id, i) => (latestIds[i] === id ? "=" : `≠${i}`)).join("");
  console.log(r.runId.slice(0, 16), "start messages:", ids.length, "| prefix of latest:", prefixMatches, "| latest[cut] is a prompt by this run:", latestIds[ids.length]?.slice(0, 8));
}
await store.dispose?.();

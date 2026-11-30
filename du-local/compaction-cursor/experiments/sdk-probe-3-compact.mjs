// Build a "compacted up to here" agent with the Cursor SDK's public store interfaces, then test recall.
// Usage: node sdk-probe-3-compact.mjs <rootDir>
import { sdk, MODEL, workspace, send } from "./sdk-common.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const root = process.argv[2];
const cwd = workspace(`${root}/ws`);
const store = new sdk.JsonlLocalAgentStore(`${root}/state`);
const local = { cwd, store, settingSources: [], autoReview: false };
const hex = (b) => Buffer.from(b).toString("hex");
const fingerprint = () => readFileSync(`${root}/state/agents.ndjson`, "utf8");

// 1. Source agent: one planted fact per turn.
const a = await sdk.Agent.create({ mode: "ask", model: MODEL, local });
console.log("A", a.agentId);
console.log("t1", (await send(a, "Read notes.txt and tell me the secret word. Also remember: my cat is called ZORBA.")).status);
console.log("t2", (await send(a, "Remember: my dog is called RUFUS. Just acknowledge briefly.")).status);
console.log("t3", (await send(a, "Remember: my bird is called KIWI. Just acknowledge briefly.")).status);
await a[Symbol.asyncDispose]();

const platform = await sdk.createAgentPlatform({ localStore: store, workspaceRef: cwd });
const cs = platform.checkpointStore;
const sourceState = await cs.loadLatest(a.agentId);
const sourceBlobs = await cs.getBlobStore(a.agentId);
const text = async (id) => {
  const data = await sourceBlobs.getBlob(undefined, id);
  const json = JSON.parse(Buffer.from(data).toString("utf8"));
  return Array.isArray(json.content) ? json.content.map((p) => p.text ?? "").join("\n") : String(json.content);
};

// 2. Cut before the user prompt that mentions RUFUS.
const ids = sourceState.rootPromptMessagesJson;
let cut = -1;
for (let i = 0; i < ids.length; i++) if ((await text(ids[i])).includes("<user_query>") && (await text(ids[i])).includes("RUFUS")) { cut = i; break; }
console.log("messages", ids.length, "cut at", cut);
if (cut < 3) throw new Error("cut not found");
const before = fingerprint();

// 3. New agent with nothing sent yet.
const b = await sdk.Agent.create({ mode: "ask", model: MODEL, local });
await b[Symbol.asyncDispose]();
console.log("B", b.agentId);
const targetBlobs = await cs.getBlobStore(b.agentId);

// 4. Copy every blob of the source agent (messages, turn nodes, step nodes) into B.
let copied = 0;
for (let cursor; ; ) {
  const page = await store.checkpoints.list({ filter: { agentIds: [a.agentId] }, ...(cursor ? { cursor } : {}) });
  for (const blobId of page.items) {
    const data = await store.checkpoints.get({ agentId: a.agentId, blobId });
    await targetBlobs.setBlob(undefined, Buffer.from(blobId, "hex"), data);
    copied++;
  }
  cursor = page.nextCursor;
  if (!cursor) break;
}
console.log("copied blobs", copied);

// 5. The summary message, shaped like Cursor's own (isSummary), with one fact found nowhere else.
const summaryJson = {
  role: "user",
  content: [{ type: "text", text: "[Previous conversation summary]: Summary:\n1. Primary Request and Intent:\n   The user asked me to read `notes.txt` (secret word PELICAN) and to remember that their cat is called ZORBA. The user also told me their favourite number is 1729.\n" }],
  providerOptions: { cursor: { isSummary: true } },
};
const summaryData = Buffer.from(JSON.stringify(summaryJson), "utf8");
const summaryId = createHash("sha256").update(summaryData).digest();
await targetBlobs.setBlob(undefined, summaryId, summaryData);
await targetBlobs.flush?.();

// 6. Edited state: system + context + summary + kept messages; all turn nodes kept for display.
const state = sourceState.clone();
state.rootPromptMessagesJson = [ids[0], ids[1], summaryId, ...ids.slice(cut)];
state.messageCountAtLastCompaction = 3;
const ref = await cs.saveCheckpoint(b.agentId, state);
console.log("saved checkpoint", ref);
const doc = await store.agents.get({ agentId: b.agentId });
console.log("B latestCheckpoint", doc?.latestCheckpoint);
const reloaded = await cs.loadLatest(b.agentId);
console.log("B messages", reloaded.rootPromptMessagesJson.length, "first3", reloaded.rootPromptMessagesJson.slice(0, 3).map((x) => hex(x).slice(0, 8)));

// 7. Resume B and ask.
const b2 = await sdk.Agent.resume(b.agentId, { model: MODEL, local });
console.log("answer", await send(b2, "Without using any tools: what are the names of my cat, dog and bird, what was the secret word, and what is my favourite number?"));
await b2[Symbol.asyncDispose]();
console.log("source agent record unchanged:", fingerprint().split("\n").find((l) => l.includes(a.agentId)) === before.split("\n").find((l) => l.includes(a.agentId)));

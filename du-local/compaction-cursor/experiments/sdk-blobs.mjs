// Decode the summary-related fields of an agent's latest checkpoint from a JSONL store.
import { sdk } from "./sdk-common.mjs";
import { readFileSync } from "node:fs";
const [stateDir, cwd] = process.argv.slice(2);
const blobs = new Map(readFileSync(`${stateDir}/checkpoints.ndjson`, "utf8").split("\n").filter(Boolean).map(JSON.parse).map((r) => [r.blobId, Buffer.from(r.dataBase64, "base64")]));
const agentId = JSON.parse(readFileSync(`${stateDir}/agents.ndjson`, "utf8").split("\n").filter(Boolean).at(-1)).agentId;
const platform = await sdk.createAgentPlatform({ localStore: new sdk.JsonlLocalAgentStore(stateDir), workspaceRef: cwd });
const s = await platform.checkpointStore.loadLatest(agentId);
const hex = (b) => Buffer.from(b).toString("hex");
const msg = (b) => { const d = blobs.get(hex(b)); if (!d) return "(missing)"; try { const j = JSON.parse(d); const c = Array.isArray(j.content) ? j.content.map((p) => p.text ?? p.type).join(" | ") : j.content; return `${j.role}${j.providerOptions ? " " + JSON.stringify(j.providerOptions) : ""}: ${String(c).slice(0, 160).replace(/\n/g, " ")}`; } catch { return `binary[${d.length}]`; } };
console.log("messages:"); for (const b of s.rootPromptMessagesJson) console.log("  ", hex(b).slice(0, 10), msg(b));
console.log("summary ->", hex(s.summary).slice(0, 10), msg(s.summary));
console.log("summaryArchives ->", s.summaryArchives.map((b) => hex(b).slice(0, 10) + " " + msg(b)));
console.log("messageCountAtLastCompaction", s.messageCountAtLastCompaction);

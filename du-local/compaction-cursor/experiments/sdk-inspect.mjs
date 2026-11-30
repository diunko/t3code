// Inspect an SDK agent's latest checkpoint (no model calls). Args: <stateDir> <workspace> [agentId]
import { sdk } from "./sdk-common.mjs";
import { readFileSync } from "node:fs";
const [stateDir, cwd, wanted] = process.argv.slice(2);
const store = new sdk.JsonlLocalAgentStore(stateDir);
const agents = readFileSync(`${stateDir}/agents.ndjson`, "utf8").split("\n").filter(Boolean).map(JSON.parse);
const agentId = wanted ?? agents.at(-1).agentId ?? agents.at(-1).agent?.agentId;
const platform = await sdk.createAgentPlatform({ localStore: store, workspaceRef: cwd });
const state = await platform.checkpointStore.loadLatest(agentId);
const show = (v) => v instanceof Uint8Array ? `bytes[${v.length}]` : Array.isArray(v) ? `array[${v.length}]${v.length && (v[0] instanceof Uint8Array) ? " of bytes" : v.length ? " of " + typeof v[0] : ""}` : typeof v === "object" && v !== null ? `{${Object.keys(v).slice(0, 8).join(",")}}` : (typeof v === "bigint" ? String(v) : JSON.stringify(v)?.slice(0, 80));
console.log("agentId", agentId);
for (const [k, v] of Object.entries(state)) if (v !== undefined && !(Array.isArray(v) && v.length === 0) && v !== "" && v !== 0 && v !== false) console.log(" ", k.padEnd(38), show(v));

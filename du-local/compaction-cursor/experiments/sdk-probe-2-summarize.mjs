// Run the SDK's native summarize() on an existing JSONL-store agent, then ask a recall question.
import { sdk, MODEL, send } from "./sdk-common.mjs";
import { readFileSync } from "node:fs";
const [stateDir, cwd] = process.argv.slice(2);
const store = new sdk.JsonlLocalAgentStore(stateDir);
const agentId = JSON.parse(readFileSync(`${stateDir}/agents.ndjson`, "utf8").split("\n").filter(Boolean).at(-1)).agentId;
const agent = await sdk.Agent.resume(agentId, { model: MODEL, local: { cwd, store, settingSources: [], autoReview: false } });
const run = await agent.summarize();
const r = await run.wait();
console.log("summarize:", r.status, (r.result ?? "").slice(0, 200), r.usage);
console.log("after:", await send(agent, "Without tools: what is my cat called, and the secret word?"));
await agent[Symbol.asyncDispose]();

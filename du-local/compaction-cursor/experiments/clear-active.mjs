import { sdk } from "./sdk-common.mjs";
const [stateDir, agentId] = process.argv.slice(2);
const s = new sdk.JsonlLocalAgentStore(stateDir);
const d = await s.agents.get({ agentId });
await s.agents.update({ agent: { ...d, activeRunId: null, status: "idle" } });
console.log("cleared", d.activeRunId);

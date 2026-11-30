// Resume an agent from a JSONL store and ask one question. Args: <stateDir> <cwd> <agentId> <question>
import { sdk, MODEL, send } from "./sdk-common.mjs";
const [stateDir, cwd, agentId, question] = process.argv.slice(2);
const store = new sdk.JsonlLocalAgentStore(stateDir);
try {
  const agent = await sdk.Agent.resume(agentId, { model: MODEL, local: { cwd, store, settingSources: [], autoReview: false } });
  console.log("answer", JSON.stringify(await send(agent, question)));
  await agent[Symbol.asyncDispose]();
} catch (e) { console.log("ERROR", e?.constructor?.name, String(e?.message ?? e).slice(0, 600)); console.log(String(e?.stack ?? "").split("\n").slice(1, 4).join("\n").slice(0, 400)); }

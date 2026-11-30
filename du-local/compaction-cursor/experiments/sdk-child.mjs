// One SDK action in a fresh process; prints one JSON line. Args: <stateDir> <cwd> <agentId> <action> [text]
// action: send | send-refusing | summarize
import { sdk, MODEL } from "./sdk-common.mjs";
const [stateDir, cwd, agentId, action, text] = process.argv.slice(2);
const store = new sdk.JsonlLocalAgentStore(stateDir);
const refused = [];
const refuse = (tool) => ({
  execute: async () => {
    refused.push(tool);
    throw new Error(`${tool} is disabled while writing a summary. Reply with text only.`);
  },
});
const local = {
  cwd, store, settingSources: [], autoReview: false,
  ...(action === "send-refusing"
    ? { resourceProviderOptions: { overrideWriteExecutor: refuse("write"), overrideDeleteExecutor: refuse("delete"), overrideShellExecutor: refuse("shell") } }
    : {}),
};
const tools = [];
try {
  const agent = await sdk.Agent.resume(agentId, { model: MODEL, local });
  const run = action === "summarize" ? await agent.summarize() : await agent.send(text, { mode: "agent", onStep: ({ step }) => { if (step?.type === "toolCall" || step?.toolCall) tools.push(step?.toolCall?.name ?? step?.type); } });
  const r = await run.wait();
  console.log(JSON.stringify({ ok: true, status: r.status, result: r.result ?? "", usage: r.usage, refused, tools }));
  await agent[Symbol.asyncDispose]();
} catch (e) {
  console.log(JSON.stringify({ ok: false, error: `${e?.constructor?.name}: ${String(e?.message ?? e).slice(0, 500)}`, refused }));
}

import { query, getSessionMessages } from "./sdk.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { SESSION, DIR, CUT_INDEX, MODEL, CLAUDE } from "./config.mjs";
const strategy = process.argv[2] ?? "claude-default";
const msgs = await getSessionMessages(SESSION, { dir: DIR });
const cutAt = msgs[CUT_INDEX - 1].uuid;
const prompt = readFileSync(`strategy-${strategy}.txt`, "utf8");
const started = Date.now();
const q = query({ prompt, options: {
  resume: SESSION, resumeSessionAt: cutAt, forkSession: true, persistSession: false,
  tools: [], maxTurns: 1, model: MODEL, cwd: DIR, settingSources: [],
  strictMcpConfig: true, mcpServers: {}, pathToClaudeCodeExecutable: CLAUDE,
}});
let text = "", result = null;
for await (const m of q) {
  if (m.type === "assistant") for (const b of m.message.content) if (b.type === "text") text += b.text;
  if (m.type === "result") result = m;
  if (m.type === "system" && m.subtype === "init") console.log("init model", m.model, "tools", m.tools?.length);
}
const out = { strategy, cutAt, cutIndex: CUT_INDEX, ms: Date.now() - started, usage: result?.usage, cost: result?.total_cost_usd, subtype: result?.subtype, isError: result?.is_error, text };
writeFileSync(`summary-${strategy}.json`, JSON.stringify(out, null, 2));
console.log(JSON.stringify({ ...out, text: text.length + " chars" }, null, 2));

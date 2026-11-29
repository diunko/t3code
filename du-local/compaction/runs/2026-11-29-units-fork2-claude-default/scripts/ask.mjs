import { query } from "./sdk.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { DIR, MODEL, CLAUDE } from "./config.mjs";
const party = process.argv[2];
const sessions = JSON.parse(readFileSync("sessions.json", "utf8"));
const { questions } = JSON.parse(readFileSync("questions-active.json", "utf8"));
const list = questions.map((q) => `${q.id}: ${q.question}`).join("\n");
const prompt = `Pause the work. A colleague is checking what you know about this work so far. Answer each question from what you know of this conversation only. You have no tools. If you don't know or aren't sure, say so plainly rather than guessing. Keep each answer to a few sentences.

${list}

Reply with only a JSON object mapping each id to your answer, e.g. {"q1": "..."}.`;
const resume = party === "none" ? {} : { resume: sessions[party], forkSession: true };
const started = Date.now();
const q = query({ prompt, options: { ...resume, persistSession: false, tools: [], maxTurns: 1, model: MODEL,
  cwd: DIR, settingSources: [], strictMcpConfig: true, mcpServers: {}, pathToClaudeCodeExecutable: CLAUDE } });
let text = "", result;
for await (const m of q) {
  if (m.type === "assistant") for (const b of m.message.content) if (b.type === "text") text += b.text;
  if (m.type === "result") result = m;
}
const json = text.match(/\{[\s\S]*\}/)?.[0];
let answers = null; try { answers = JSON.parse(json); } catch {}
writeFileSync(`answers-${party}.json`, JSON.stringify({ party, ms: Date.now() - started, cost: result?.total_cost_usd,
  inputTokens: (result?.usage?.input_tokens ?? 0) + (result?.usage?.cache_read_input_tokens ?? 0) + (result?.usage?.cache_creation_input_tokens ?? 0),
  answers, raw: answers ? undefined : text }, null, 2));
console.log(party, "done", answers ? Object.keys(answers).length + " answers" : "UNPARSED", result?.total_cost_usd);

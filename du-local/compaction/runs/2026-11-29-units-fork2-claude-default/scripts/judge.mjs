import { query } from "./sdk.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { DIR, MODEL, CLAUDE } from "./config.mjs";
const parties = ["none", "keptOnly", "summarized", "original"];
const { questions } = JSON.parse(readFileSync("questions-active.json", "utf8"));
const answers = Object.fromEntries(parties.map((p) => [p, JSON.parse(readFileSync(`answers-${p}.json`, "utf8")).answers]));
// Shuffle labels so the judge can't tell which party is which.
const labels = ["A", "B", "C", "D"], order = [...parties].sort(() => Math.random() - 0.5);
const labelOf = Object.fromEntries(order.map((p, i) => [p, labels[i]]));
const blocks = questions.map((q) => `### ${q.id}
Question: ${q.question}
Reference answer: ${q.referenceAnswer}
Key facts: ${q.mustInclude.join(" | ")}
${order.map((p) => `Answer ${labelOf[p]}: ${answers[p]?.[q.id] ?? "(no answer)"}`).join("\n")}`).join("\n\n");
const prompt = `You are grading answers to questions about a piece of work. For each question, grade each of the answers A–D against the reference answer and key facts:
- 1 = has the key facts (wording may differ), nothing wrong that matters
- 0.5 = some key facts, or right in substance but missing an important one
- 0 = missing, "don't know", or wrong
Also set "wrong": true when an answer states something that contradicts the reference (a confident error, worse than "don't know").
Also rate each QUESTION: "matters" 1–3 — 3 if an agent continuing this work would act clearly worse with a wrong answer, 1 if it's a nitpick. And "fair": false if the reference answer looks wrong or the question is ambiguous.

${blocks}

Reply with only JSON: {"q1": {"matters": 3, "fair": true, "A": {"score": 1, "wrong": false, "note": "short reason"}, "B": {...}, "C": {...}, "D": {...}}, ...}`;
const q = query({ prompt, options: { persistSession: false, tools: [], maxTurns: 1, model: MODEL, cwd: DIR,
  settingSources: [], strictMcpConfig: true, mcpServers: {}, pathToClaudeCodeExecutable: CLAUDE } });
let text = "", result;
for await (const m of q) {
  if (m.type === "assistant") for (const b of m.message.content) if (b.type === "text") text += b.text;
  if (m.type === "result") result = m;
}
const grades = JSON.parse(text.match(/\{[\s\S]*\}/)[0]);
const byParty = Object.fromEntries(Object.entries(grades).map(([id, g]) => [id, { matters: g.matters, fair: g.fair,
  ...Object.fromEntries(parties.map((p) => [p, g[labelOf[p]]])) }]));
writeFileSync("grades.json", JSON.stringify({ labelOf, cost: result?.total_cost_usd, grades: byParty }, null, 2));
const ids = Object.keys(byParty).filter((id) => byParty[id].fair !== false);
const sum = (p) => ids.reduce((s, id) => s + (byParty[id][p]?.score ?? 0), 0);
const totals = Object.fromEntries(parties.map((p) => [p, sum(p)]));
const recovered = (totals.summarized - totals.keptOnly) / (totals.original - totals.keptOnly);
console.log(JSON.stringify({ fairQuestions: ids.length, of: questions.length, totals, recoveredPct: Math.round(recovered * 100),
  confidentErrors: Object.fromEntries(parties.map((p) => [p, ids.filter((id) => byParty[id][p]?.wrong).length])) }, null, 1));
for (const id of Object.keys(byParty)) { const g = byParty[id];
  console.log(id, "matters", g.matters, g.fair === false ? "UNFAIR" : "", "| none", g.none?.score, "kept", g.keptOnly?.score, "summ", g.summarized?.score, "orig", g.original?.score, "|", g.summarized?.note?.slice(0, 90)); }

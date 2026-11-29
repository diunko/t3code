import { getSessionMessages } from "./sdk.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { SESSION, DIR, CUT_INDEX } from "./config.mjs";
const strategy = process.argv[2] ?? "claude-default";
const summary = JSON.parse(readFileSync(`summary-${strategy}.json`, "utf8")).text.match(/<summary>([\s\S]*)<\/summary>/)[1];
const msgs = await getSessionMessages(SESSION, { dir: DIR });
const textOf = (m, withTools) => {
  const c = m.message?.content; if (typeof c === "string") return c;
  return (c ?? []).map((b) => b.type === "text" ? b.text : withTools && b.type === "tool_use" ? JSON.stringify(b.input) : "").join("\n");
};
const head = msgs.slice(0, CUT_INDEX), tail = msgs.slice(CUT_INDEX);
const headText = head.map((m) => textOf(m, true)).join("\n"), tailText = tail.map((m) => textOf(m, true)).join("\n");
// 1. Exact details: paths, file names, code identifiers, hashes, ids.
const patterns = [
  /(?:[\w.-]+\/)+[\w.-]+\.\w{1,5}/g, /\b[\w-]+\.(?:ts|tsx|md|mjs|json|sql)\b/g,
  /\b[a-z]+[A-Z]\w{3,}\b/g, /\b[A-Z][a-z]+[A-Z]\w{3,}\b/g, /\b[0-9a-f]{10}\b/g,
];
const count = new Map();
for (const p of patterns) for (const m of headText.matchAll(p)) count.set(m[0], (count.get(m[0]) ?? 0) + 1);
const ids = [...count.entries()].filter(([k]) => !/^(https?|node_modules)/.test(k));
const norm = (s) => s.toLowerCase();
const S = norm(summary);
const has = (k) => S.includes(norm(k)) || S.includes(norm(k.split("/").at(-1)));
const rows = ids.map(([k, n]) => ({ id: k, mentions: n, usedAfterCut: tailText.includes(k), inSummary: has(k) }))
  .sort((a, b) => Number(b.usedAfterCut) - Number(a.usedAfterCut) || b.mentions - a.mentions);
const share = (xs) => xs.length ? Math.round(100 * xs.filter((x) => x.inSummary).length / xs.length) : null;
const used = rows.filter((r) => r.usedAfterCut);
const headOnly = rows.filter((r) => !r.usedAfterCut);
// 2. The human's own words before the cut: each sentence of their prompts, by content-word overlap.
const stop = new Set("the a an and or of to in on for is it be that this with as are you your i we not do at by from can will should into than then so if all any its".split(" "));
const words = (s) => (s.toLowerCase().match(/[a-z0-9_.\/-]{3,}/g) ?? []).filter((w) => !stop.has(w));
const summaryWords = new Set(words(summary));
const humanPrompts = head.filter((m) => m.type === "user" && typeof textOf(m) === "string" && textOf(m).trim() && !textOf(m).startsWith("Delegated task") && !(Array.isArray(m.message.content) && m.message.content.some((b) => b.type === "tool_result")));
const sentences = humanPrompts.flatMap((m) => textOf(m).split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter((s) => words(s).length >= 4));
const userWords = sentences.map((s) => { const w = words(s); const hit = w.filter((x) => summaryWords.has(x)).length / w.length;
  return { sentence: s, overlap: Math.round(hit * 100), label: hit >= 0.7 ? "kept" : hit >= 0.4 ? "partial" : "lost" }; });
const tally = (l) => userWords.filter((u) => u.label === l).length;
const out = { strategy, details: { total: rows.length, coveredPct: share(rows), usedAfterCut: used.length, usedAfterCutCoveredPct: share(used),
  headOnly: headOnly.length, headOnlyCoveredPct: share(headOnly),
  headOnlyMissing: headOnly.filter((r) => !r.inSummary).sort((a, b) => b.mentions - a.mentions).map((r) => `${r.id} ×${r.mentions}`),
  headOnlyKept: headOnly.filter((r) => r.inSummary).map((r) => r.id) },
  userWords: { humanPrompts: humanPrompts.length, sentences: sentences.length, kept: tally("kept"), partial: tally("partial"), lost: tally("lost"), rows: userWords } };
writeFileSync(`checks-${strategy}.json`, JSON.stringify(out, null, 2));
console.log(JSON.stringify({ ...out.details, headOnlyMissing: out.details.headOnlyMissing.slice(0, 25), headOnlyKept: out.details.headOnlyKept.length }, null, 1), "\nuser words:", JSON.stringify({ ...out.userWords, rows: undefined }));

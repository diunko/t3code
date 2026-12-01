// What the summary kept, by text matching and without a model. Rough: see working-docs/03.
import { isPrompt, textOf } from "./util.mjs";

const PATTERNS = [ // Paths, file names, code names, hashes.
  /(?:[\w.-]+\/)+[\w.-]+\.\w{1,5}/g, /\b[\w-]+\.(?:ts|tsx|md|mjs|json|sql)\b/g,
  /\b[a-z]+[A-Z]\w{3,}\b/g, /\b[A-Z][a-z]+[A-Z]\w{3,}\b/g, /\b[0-9a-f]{10}\b/g,
];
const STOP = new Set("the a an and or of to in on for is it be that this with as are you your i we not do at by from can will should into than then so if all any its".split(" "));
const words = (s) => (s.toLowerCase().match(/[a-z0-9_.\/-]{3,}/g) ?? []).filter((w) => !STOP.has(w));
const share = (rows) => (rows.length ? Math.round((100 * rows.filter((r) => r.inSummary).length) / rows.length) : null);

export function runChecks({ strategy, summary, head, tail }) {
  // 1. Exact details, and whether each one is in the summary.
  const headText = head.map((m) => textOf(m, true)).join("\n"), tailText = tail.map((m) => textOf(m, true)).join("\n");
  const count = new Map();
  for (const pattern of PATTERNS) for (const [id] of headText.matchAll(pattern)) count.set(id, (count.get(id) ?? 0) + 1);
  const lower = summary.toLowerCase();
  const rows = [...count].filter(([id]) => !/^(https?|node_modules)/.test(id)).map(([id, mentions]) => ({ id, mentions, usedAfterCut: tailText.includes(id),
    inSummary: lower.includes(id.toLowerCase()) || lower.includes(id.split("/").at(-1).toLowerCase()) })).sort((a, b) => b.mentions - a.mentions);
  const used = rows.filter((r) => r.usedAfterCut), headOnly = rows.filter((r) => !r.usedAfterCut);

  // 2. The human's own sentences before the cut, by how many of their words the summary has.
  const summaryWords = new Set(words(summary));
  const prompts = head.filter((m) => isPrompt(m) && !textOf(m).startsWith("Delegated task"));
  const sentences = prompts.flatMap((m) => textOf(m).split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter((s) => words(s).length >= 4));
  const userWords = sentences.map((sentence) => {
    const w = words(sentence), hit = w.filter((x) => summaryWords.has(x)).length / w.length;
    return { sentence, overlap: Math.round(hit * 100), label: hit >= 0.7 ? "kept" : hit >= 0.4 ? "partial" : "lost" };
  });
  const tally = (label) => userWords.filter((u) => u.label === label).length;
  return {
    strategy,
    details: { total: rows.length, coveredPct: share(rows), usedAfterCut: used.length, usedAfterCutCoveredPct: share(used),
      headOnly: headOnly.length, headOnlyCoveredPct: share(headOnly),
      headOnlyMissing: headOnly.filter((r) => !r.inSummary).map((r) => `${r.id} ×${r.mentions}`), headOnlyKept: headOnly.filter((r) => r.inSummary).map((r) => r.id) },
    userWords: { humanPrompts: prompts.length, sentences: sentences.length, kept: tally("kept"), partial: tally("partial"), lost: tally("lost"), rows: userWords },
  };
}

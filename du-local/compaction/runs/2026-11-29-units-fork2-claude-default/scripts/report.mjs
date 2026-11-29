import { getSessionMessages } from "./sdk.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { SESSION, DIR, CUT_INDEX } from "./config.mjs";
const strategy = process.argv[2] ?? "claude-default";
const read = (f) => JSON.parse(readFileSync(f, "utf8"));
const summary = read(`summary-${strategy}.json`), checks = read(`checks-${strategy}.json`), grades = read("grades.json").grades;
const sessions = read("sessions.json"), { questions } = read("questions-active.json");
const answers = Object.fromEntries(["none", "keptOnly", "summarized", "original"].map((p) => [p, read(`answers-${p}.json`)]));
const msgs = await getSessionMessages(SESSION, { dir: DIR });
const firstPrompt = typeof msgs[0].message.content === "string" ? msgs[0].message.content : msgs[0].message.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
const body = summary.text.match(/<summary>([\s\S]*)<\/summary>/)[1].trim();
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const parties = [["none", "No context"], ["keptOnly", "Kept part only"], ["summarized", "Summary + kept"], ["original", "Full original"]];
const total = (p) => Object.values(grades).reduce((s, g) => s + (g[p]?.score ?? 0), 0);
const totals = Object.fromEntries(parties.map(([p]) => [p, total(p)]));
const recovered = Math.round(100 * (totals.summarized - totals.keptOnly) / (totals.original - totals.keptOnly));
const chip = (g) => { const s = g?.score ?? 0; return `<span class="score s${String(s).replace(".", "")}${g?.wrong ? " wrong" : ""}" title="${esc(g?.note)}">${s === 1 ? "1" : s === 0.5 ? "½" : "0"}</span>`; };
const qRows = questions.map((q) => { const g = grades[q.id] ?? {};
  return `<details class="q"><summary><span class="qid">${q.id}</span><span class="qtext">${esc(q.question)}</span><span class="matters m${g.matters}" title="How much a wrong answer would hurt">${"●".repeat(g.matters ?? 0)}${"○".repeat(3 - (g.matters ?? 0))}</span>${parties.map(([p]) => chip(g[p])).join("")}</summary>
  <div class="qbody"><p class="cat">${esc(q.category)} · from messages ${q.sourceMessages.join(", ")}${q.neededAt?.length ? ` · needed at ${q.neededAt.join(", ")}` : ""}</p>
  <p><b>Reference.</b> ${esc(q.referenceAnswer)}</p><p class="why"><b>Why it matters.</b> ${esc(q.whyItMatters)}</p>
  <div class="answers">${parties.map(([p, label]) => `<div class="ans"><h4>${label} ${chip(g[p])}</h4><p>${esc(answers[p].answers?.[q.id])}</p><p class="note">${esc(g[p]?.note)}</p></div>`).join("")}</div></div></details>`; }).join("");
const uw = checks.userWords;
const uwRows = uw.rows.filter((r) => r.label !== "kept").map((r) => `<li class="${r.label}"><span class="lab">${r.label} · ${r.overlap}%</span> ${esc(r.sentence)}</li>`).join("");
const d = checks.details;
const fmt = (n) => n.toLocaleString("en-US");
const html = `<title>Compaction Bench</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap">
<style>
/* Layout: one reading column; scores lead, evidence below, source texts side by side at the end. */
:root { --bg:#f6f7f9; --panel:#ffffff; --ink:#1b2230; --muted:#5d6779; --line:#dde2ea; --accent:#2f5fd0;
  --good:#1f8a4c; --part:#b07a12; --bad:#c23b3b; --goodbg:#e3f3ea; --partbg:#f8eed8; --badbg:#f8e3e3;
  --sans:"IBM Plex Sans",system-ui,sans-serif; --mono:"IBM Plex Mono",ui-monospace,monospace; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { color-scheme:dark; --bg:#12161d; --panel:#1a2029; --ink:#e4e8ef; --muted:#97a1b3; --line:#2b3340; --accent:#7c9ff0;
  --good:#5cc48a; --part:#e0b04a; --bad:#ef7a7a; --goodbg:#1b3326; --partbg:#3a2f15; --badbg:#3d1f22; } }
:root[data-theme="dark"] { color-scheme:dark; --bg:#12161d; --panel:#1a2029; --ink:#e4e8ef; --muted:#97a1b3; --line:#2b3340; --accent:#7c9ff0;
  --good:#5cc48a; --part:#e0b04a; --bad:#ef7a7a; --goodbg:#1b3326; --partbg:#3a2f15; --badbg:#3d1f22; }
body { background:var(--bg); color:var(--ink); font:15px/1.55 var(--sans); padding-block:28px 64px;
  padding-left:max(16px, env(safe-area-inset-left, 0px)); padding-right:max(16px, env(safe-area-inset-right, 0px)); }
main { max-width:1080px; margin:0 auto; display:grid; gap:28px; }
h1 { font-size:26px; margin:0; font-weight:600; text-wrap:balance; } h2 { font-size:17px; margin:0 0 10px; font-weight:600; }
.sub { color:var(--muted); margin:4px 0 0; } code, .mono { font-family:var(--mono); font-size:13px; }
.stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); gap:12px; }
.stat { background:var(--panel); border:1px solid var(--line); border-radius:8px; padding:12px 14px; }
.stat .k { color:var(--muted); font-size:12px; text-transform:uppercase; letter-spacing:.05em; }
.stat .v { font-size:22px; font-weight:600; font-variant-numeric:tabular-nums; } .stat .n { color:var(--muted); font-size:13px; }
section { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:18px; }
.legend { display:flex; flex-wrap:wrap; gap:6px 14px; color:var(--muted); font-size:13px; margin-bottom:10px; align-items:center; }
.cols { display:flex; gap:4px; justify-content:flex-end; color:var(--muted); font-size:11px; text-transform:uppercase; letter-spacing:.04em; padding-right:2px; }
.cols span { width:30px; text-align:center; }
.q { border-top:1px solid var(--line); } .q:first-of-type { border-top:0; }
.q > summary { display:flex; align-items:center; gap:8px; padding:9px 2px; cursor:pointer; list-style:none; }
.q > summary:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
.qid { font-family:var(--mono); color:var(--muted); width:30px; flex:none; } .qtext { flex:1; min-width:0; }
.matters { font-size:10px; letter-spacing:1px; color:var(--muted); width:34px; flex:none; text-align:center; }
.score { width:30px; height:24px; flex:none; display:inline-grid; place-items:center; border-radius:5px; font-weight:600; font-variant-numeric:tabular-nums; font-size:13px; }
.s1 { background:var(--goodbg); color:var(--good); } .s05 { background:var(--partbg); color:var(--part); } .s0 { background:var(--badbg); color:var(--bad); }
.score.wrong { outline:2px solid var(--bad); }
.qbody { padding:4px 0 14px 38px; display:grid; gap:8px; } .qbody p { margin:0; } .cat, .note { color:var(--muted); font-size:13px; }
.answers { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:10px; }
.ans { border:1px solid var(--line); border-radius:8px; padding:10px; font-size:14px; }
.ans h4 { margin:0 0 6px; font-size:13px; display:flex; justify-content:space-between; align-items:center; font-weight:600; }
ul.uw { list-style:none; margin:0; padding:0; display:grid; gap:6px; }
ul.uw li { padding:6px 10px; border-radius:6px; } li.lost { background:var(--badbg); } li.partial { background:var(--partbg); }
.lab { font-family:var(--mono); font-size:12px; color:var(--muted); margin-right:6px; }
.tags { display:flex; flex-wrap:wrap; gap:6px; } .tags span { font-family:var(--mono); font-size:12px; border:1px solid var(--line); border-radius:4px; padding:1px 6px; overflow-wrap:anywhere; }
.side { display:grid; grid-template-columns:1fr 1fr; gap:14px; } @media (max-width:760px) { .side { grid-template-columns:1fr; } .qbody { padding-left:0; } }
.text { white-space:pre-wrap; font-size:13.5px; line-height:1.5; max-height:640px; overflow:auto; border:1px solid var(--line); border-radius:8px; padding:12px; background:var(--bg); }
.caveat { color:var(--muted); font-size:13px; margin:8px 0 0; }
</style>
<main>
<header><h1>Compaction Bench</h1>
<p class="sub">Strategy <b>${esc(strategy)}</b> (Claude Code's own "summarize up to here" prompt) on <b>[test fork 2] Units of understanding</b>. Cut before message ${CUT_INDEX} of ${msgs.length}: everything before it became the summary, everything after was kept as is.</p></header>
<div class="stats">
<div class="stat"><div class="k">Context</div><div class="v">322k → 101k</div><div class="n">tokens, measured by Claude</div></div>
<div class="stat"><div class="k">Questions recovered</div><div class="v">${recovered}%</div><div class="n">of the gap between kept-only (${totals.keptOnly}) and full original (${totals.original}) · summary ${totals.summarized} of ${questions.length}</div></div>
<div class="stat"><div class="k">Your words</div><div class="v">${uw.kept} / ${uw.sentences}</div><div class="n">sentences kept · ${uw.partial} partial · ${uw.lost} lost</div></div>
<div class="stat"><div class="k">Details only before the cut</div><div class="v">${d.headOnlyKept.length} / ${d.headOnly}</div><div class="n">identifiers in the summary</div></div>
<div class="stat"><div class="k">Summary call</div><div class="v">${Math.round(summary.ms / 1000)} s</div><div class="n">${fmt(summary.usage.output_tokens)} tokens out · ≈$${summary.cost.toFixed(2)} at API prices · no cache hit</div></div>
</div>
<section><h2>Questions</h2>
<div class="legend"><span>Click a question for the reference and all four answers.</span><span><span class="score s1">1</span> right</span><span><span class="score s05">½</span> partly</span><span><span class="score s0">0</span> missing</span><span><span class="score s0 wrong">0</span> confidently wrong</span><span>●●● how much a wrong answer would hurt</span></div>
<div class="cols"><span style="width:34px">Hurts</span>${parties.map(([, l]) => `<span title="${l}">${l.split(" ")[0].replace("Summary", "Sum").replace("Kept", "Kept").replace("Full", "Orig").replace("No", "None")}</span>`).join("")}</div>
${qRows}
<p class="caveat">Questions were written by a separate agent from the whole session, using what the work after the cut depended on. Two whose answers also appear after the cut were dropped. Answers were graded blind by one model call; parties were shuffled and unlabeled.</p></section>
<section><h2>Your words before the cut</h2><p class="caveat" style="margin:0 0 10px">Sentences from your prompt, by how many of their content words appear in the summary. A rough signal: a reworded sentence can read as lost. Only partial and lost ones are listed.</p><ul class="uw">${uwRows}</ul></section>
<section><h2>Details only before the cut, missing from the summary</h2><div class="tags">${d.headOnlyMissing.map((x) => `<span>${esc(x)}</span>`).join("")}</div>
<p class="caveat">Paths, file names, code names and hashes that appear before the cut and never after it. Pattern-matched, so it includes noise.</p></section>
<section><h2>Before the cut, and the summary that replaced it</h2><div class="side">
<div><h2 style="font-size:14px">Your prompt (message 0)</h2><div class="text">${esc(firstPrompt)}</div></div>
<div><h2 style="font-size:14px">Summary (${fmt(body.length)} characters)</h2><div class="text">${esc(body)}</div></div></div></section>
<section><h2>Open it yourself</h2><p class="mono" style="margin:0;overflow-wrap:anywhere">cd ${esc(DIR)} &amp;&amp; claude --resume ${esc(sessions.summarized)}</p>
<p class="caveat">A new session; the original ${esc(SESSION)} is untouched. A control session with the kept part only: ${esc(sessions.keptOnly)}.</p></section>
</main>`;
writeFileSync(`report-${strategy}.html`, html);
console.log("written", html.length);

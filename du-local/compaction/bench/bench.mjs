// Compaction benchmark. See README.md. Never prints session text: that stays in the private data repo.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  buildClaudeCompactedSession, claudeForkCompactionSessionId, extractClaudeSummary,
  isClaudeForkCompactionRefusal, planClaudeCompactedSession, verifyClaudeCompactedSession,
} from "../../../apps/server/src/orchestration-v2/Adapters/ClaudeForkCompaction.ts";
import { runChecks } from "./checks.mjs";
import * as lib from "./lib.mjs";
import { renderReport } from "./report.mjs";
import { BenchError, isPrompt, parseJson, readJson, readJsonl, sha, textOf } from "./util.mjs";

const PARTIES = ["none", "keptOnly", "summarized", "original"];
const CONTROL_TEXT = "This session is being continued from a previous conversation. The earlier portion of the conversation is not available.";
const COMMANDS = "setup, clean, render, summarize, build, measure, ask, judge, checks, report, run, compare, status, prompt";

const { values: flags, positionals: [command, caseName] } = parseArgs({ allowPositionals: true, options: {
  strategy: { type: "string", default: "claude-default" }, model: { type: "string" }, "judge-model": { type: "string" },
  run: { type: "string" }, new: { type: "boolean" }, yes: { type: "boolean" }, "dry-run": { type: "boolean" }, force: { type: "boolean" },
} });
const dryRun = flags["dry-run"];
const dollars = (n) => (n == null ? "?" : `$${n.toFixed(2)}`);

// ---------------------------------------------------------------- runs

/** The run to work on: --run, else the latest one of this strategy and model, else a new one for today. */
function openRun(c) {
  const model = flags.model ?? c.model;
  const suffix = `${flags.strategy}${model === c.model ? "" : `_${model.replace(/[^\w.-]/g, "-")}`}`;
  const existing = lib.listDirs(c.runsDir);
  const matching = existing.filter((name) => name.slice(11).replace(/_\d+$/, "") === suffix);
  if (flags.run && !existing.includes(flags.run)) throw new BenchError(`No run "${flags.run}". Runs: ${existing.join(", ") || "none"}`);
  let name = flags.run ?? (flags.new ? undefined : matching.at(-1));
  if (!name) {
    const base = `${new Date().toISOString().slice(0, 10)}-${suffix}`;
    for (let n = 1; !name || existing.includes(name); n++) name = n === 1 ? base : `${base}_${n}`;
  }
  return describeRun(c, name);
}

function describeRun(c, name) {
  const file = (f) => path.join(c.runsDir, name, f);
  const read = (f) => (fs.existsSync(file(f)) ? readJson(file(f)) : undefined);
  const info = read("run.json");
  // Folder names are <date>-<strategy>[_<model>][_<n>]. Runs from before the bench have no run.json.
  const strategy = info?.strategy ?? name.slice(11).split("_")[0];
  const asked = fs.existsSync(path.join(c.runsDir, name)) ? {} : { model: flags.model, judgeModel: flags["judge-model"] };
  return {
    name, info, strategy, model: info?.model ?? asked.model ?? c.model, judgeModel: info?.judgeModel ?? asked.judgeModel ?? c.model, file, read,
    has: (f) => fs.existsSync(file(f)),
    write: (f, value) => lib.writePrivate(file(f), typeof value === "string" ? value : JSON.stringify(value, null, 2)),
    summaryFile: `summary-${strategy}.json`, checksFile: `checks-${strategy}.json`, reportFile: `report-${strategy}.html`,
  };
}

/** Records what the run is made of, or checks it's unchanged, so one run never mixes two prompts. */
function pinRun(c, run) {
  const inputs = { promptSha: sha(lib.strategyPrompt(run.strategy)), sourceSha: sha(fs.readFileSync(c.source)), questionsSha: c.questionsSha, cutIndex: c.cutIndex };
  if (run.info) {
    const changed = Object.keys(inputs).filter((key) => run.info[key] !== inputs[key]);
    if (changed.length) throw new BenchError(`${changed.join(", ")} changed since run ${run.name} started. Use --new.`);
    const models = [[flags.model, run.model], [flags["judge-model"], run.judgeModel]];
    if (models.some(([asked, used]) => asked && asked !== used)) throw new BenchError(`Run ${run.name} uses ${run.model}, judged by ${run.judgeModel}. Use --new.`);
    return;
  }
  if (run.has(run.summaryFile)) return; // From before the bench: complete, and left as it is.
  run.info = { case: c.name, strategy: run.strategy, model: run.model, judgeModel: run.judgeModel,
    ...inputs, sdk: lib.sdkVersion, claudeCode: lib.claudeVersion(), createdAt: new Date().toISOString() };
  if (!dryRun) run.write("run.json", run.info);
}

/** Saves a paid reply that can't be used, so that it can be looked at, and stops. */
function reject(run, label, out, why) {
  run.write(`failed-${label}-${Date.now()}.json`, out);
  throw new BenchError(`${label}: ${why}. The reply (${dollars(out.cost)}) is saved in the run; run the step again to retry.`);
}

const skip = (run, f) => !dryRun && run.has(f) && (console.log(`${f}: already there`), true);
const jsonObject = (text) => { try { return parseJson(text.match(/\{[\s\S]*\}/)?.[0], "The reply"); } catch { return null; } };

// ---------------------------------------------------------------- steps

async function setup(c) {
  const target = lib.installSession(c, c.sourceSessionId, c.source);
  if (c.cutIndex === undefined) return console.log(`installed ${target}\nNo cutIndex in case.json yet, so nothing more to check.`);
  const { messages } = await lib.sourceSession(c);
  const before = messages[c.cutIndex - 1], first = messages[c.cutIndex];
  if (before?.type !== "assistant" || !first || !isPrompt(first)) throw new BenchError(`The cut at ${c.cutIndex} isn't before a prompt that follows a finished turn.`);
  console.log(`ok: ${target}\n${messages.length} messages, the cut before ${c.cutIndex} keeps ${messages.length - c.cutIndex}`);
}

/** Removes what the bench installed for a case, and only if it's still identical to the data repo's copy. */
function clean(c) {
  const copies = [c.source, ...lib.listDirs(c.runsDir).flatMap((run) =>
    ["summarized-session.jsonl", "kept-only-session.jsonl"].map((f) => path.join(c.runsDir, run, f)).filter((f) => fs.existsSync(f)))];
  const folder = path.dirname(lib.sessionFile(c, c.sourceSessionId));
  for (const copy of copies) {
    const id = copy === c.source ? c.sourceSessionId : readJsonl(copy)[0].sessionId;
    const target = lib.sessionFile(c, id);
    if (!fs.existsSync(target)) continue;
    if (!fs.readFileSync(target).equals(fs.readFileSync(copy))) { console.log(`left, it was changed: ${target}`); continue; }
    fs.rmSync(target);
    console.log(`removed ${target}`);
  }
  // Claude leaves an empty memory folder next to the sessions.
  for (const dir of [path.join(folder, "memory"), folder, c.cwd, path.dirname(c.cwd)]) {
    if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  }
}

async function summarize(c, run) {
  pinRun(c, run);
  if (skip(run, run.summaryFile)) return;
  const { messages } = await lib.sourceSession(c);
  const cutAt = messages[c.cutIndex - 1].uuid;
  const out = await lib.call(c, { label: "summarize", prompt: lib.strategyPrompt(run.strategy), model: run.model, resume: c.sourceSessionId, at: cutAt, dryRun });
  if (dryRun) return;
  const why = out.failure ?? (extractClaudeSummary(out.text) ? undefined : "no <summary> in the reply");
  if (why) reject(run, "summarize", out, why);
  run.write(run.summaryFile, { strategy: run.strategy, cutAt, cutIndex: c.cutIndex, ...out });
}

/** Builds both sessions with production's builder; the control has a fixed line instead of the summary. */
async function build(c, run) {
  if (!dryRun) pinRun(c, run);
  if (skip(run, "sessions.json")) return installBuilt(c, run);
  const stored = run.read(run.summaryFile);
  if (!stored) { if (dryRun) return console.log("build: needs a summary first"); throw new BenchError("Run summarize first."); }
  const summary = extractClaudeSummary(stored.text);
  if (!summary) throw new BenchError("No <summary> in the stored reply.");
  const { file, messages, rows } = await lib.sourceSession(c);
  const plan = planClaudeCompactedSession({ entries: rows, liveChain: messages, cutUuid: messages[c.cutIndex - 1].uuid,
    headUuid: messages.at(-1).uuid, cutMessageText: textOf(messages[c.cutIndex]) });
  if (isClaudeForkCompactionRefusal(plan)) throw new BenchError(plan.refusal);
  const sessions = { original: c.sourceSessionId };
  for (const [party, f] of [["summarized", "summarized-session.jsonl"], ["keptOnly", "kept-only-session.jsonl"]]) {
    // The ID follows from the run, so building again after an interruption gives the same session.
    const sessionId = claudeForkCompactionSessionId(`bench:${c.name}:${run.name}:${party}`);
    const built = buildClaudeCompactedSession({ kept: plan.kept, sourceSessionId: c.sourceSessionId, sessionId, summary, sourceTranscriptPath: file });
    const entries = [...built.entries];
    if (party === "keptOnly") entries[0] = { ...entries[0], message: { role: "user", content: CONTROL_TEXT } };
    console.log(`build: ${party} ${sessionId}, ${entries.length} entries`);
    if (dryRun) continue;
    run.write(f, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
    lib.installSession(c, sessionId, run.file(f));
    const liveChain = await lib.getSessionMessages(sessionId, { dir: c.cwd });
    if (!verifyClaudeCompactedSession({ liveChain, summaryUuid: built.summaryUuid, headUuid: built.headUuid, expectedLength: 1 + plan.liveCount })) {
      throw new BenchError(`Claude doesn't read the built ${party} session as expected.`);
    }
    sessions[party] = sessionId;
  }
  if (!dryRun) run.write("sessions.json", sessions);
}

/** Built sessions come with the run folder, so a run started elsewhere continues here. */
function installBuilt(c, run) {
  const sessions = run.read("sessions.json");
  if (!sessions) throw new BenchError("Run build first.");
  lib.installSession(c, c.sourceSessionId, c.source);
  lib.installSession(c, sessions.summarized, run.file("summarized-session.jsonl"));
  lib.installSession(c, sessions.keptOnly, run.file("kept-only-session.jsonl"));
  return sessions;
}

async function measure(c, run) {
  if (dryRun) return console.log("measure: getContextUsage on the original and the summarized session, no message sent");
  pinRun(c, run);
  if (skip(run, "tokens.json")) return;
  const sessions = installBuilt(c, run);
  const before = await lib.contextTokens(c, sessions.original, run.model);
  const after = await lib.contextTokens(c, sessions.summarized, run.model);
  run.write("tokens.json", { before, after, model: run.model, sdk: lib.sdkVersion, claudeCode: lib.claudeVersion() });
  console.log(`measure: ${before} to ${after} tokens, $0.00`);
}

async function ask(c, run) {
  if (!dryRun) pinRun(c, run);
  const list = c.questions.map((q) => `${q.id}: ${q.question}`).join("\n");
  const prompt = `Pause the work. A colleague is checking what you know about this work so far. Answer each question from what you know of this conversation only. You have no tools. If you don't know or aren't sure, say so plainly rather than guessing. Keep each answer to a few sentences.

${list}

Reply with only a JSON object mapping each id to your answer, e.g. {"q1": "..."}.`;
  const todo = PARTIES.filter((party) => !skip(run, `answers-${party}.json`));
  const sessions = dryRun ? run.read("sessions.json") ?? { original: c.sourceSessionId, keptOnly: "(not built yet)", summarized: "(not built yet)" }
    : todo.length ? installBuilt(c, run) : {};
  for (const party of todo) {
    const out = await lib.call(c, { label: `ask ${party}`, prompt, model: run.model, resume: party === "none" ? undefined : sessions[party], dryRun });
    if (dryRun) continue;
    const answers = jsonObject(out.text);
    const missing = c.questions.filter((q) => !answers?.[q.id]).length;
    const why = out.failure ?? (missing ? `${missing} questions without an answer` : undefined);
    if (why) reject(run, `ask-${party}`, out, why);
    const { text: _text, ...rest } = out;
    run.write(`answers-${party}.json`, { party, ...rest, answers });
  }
}

async function judge(c, run) {
  if (!dryRun) pinRun(c, run);
  if (skip(run, "grades.json")) return;
  const missing = PARTIES.filter((party) => !run.has(`answers-${party}.json`));
  if (missing.length) {
    if (dryRun) return console.log(`judge: needs answers first (${missing.join(", ")})`);
    throw new BenchError(`Run ask first: ${missing.join(", ")}`);
  }
  const answers = Object.fromEntries(PARTIES.map((p) => [p, run.read(`answers-${p}.json`).answers]));
  // Shuffled, so the judge can't tell which party is which.
  const labels = ["A", "B", "C", "D"], order = [...PARTIES].sort(() => Math.random() - 0.5);
  const labelOf = Object.fromEntries(order.map((p, i) => [p, labels[i]]));
  const blocks = c.questions.map((q) => `### ${q.id}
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
  const out = await lib.call(c, { label: "judge", prompt, model: run.judgeModel, dryRun });
  if (dryRun) return;
  const grades = jsonObject(out.text);
  const incomplete = c.questions.filter((q) => labels.some((l) => typeof grades?.[q.id]?.[l]?.score !== "number")).length;
  const why = out.failure ?? (incomplete ? `${incomplete} questions not fully graded` : undefined);
  if (why) reject(run, "judge", out, why);
  const byParty = Object.fromEntries(Object.entries(grades).map(([id, g]) => [id, { matters: g.matters, fair: g.fair,
    ...Object.fromEntries(PARTIES.map((p) => [p, g[labelOf[p]]])) }]));
  const { text: _text, ...rest } = out;
  run.write("grades.json", { labelOf, ...rest, grades: byParty });
}

async function checks(c, run) {
  if (!dryRun) pinRun(c, run);
  if (skip(run, run.checksFile)) return;
  const stored = run.read(run.summaryFile);
  if (!stored) { if (dryRun) return console.log("checks: needs a summary first"); throw new BenchError("Run summarize first."); }
  const { messages } = await lib.sourceSession(c);
  const out = runChecks({ strategy: run.strategy, summary: extractClaudeSummary(stored.text), head: messages.slice(0, c.cutIndex), tail: messages.slice(c.cutIndex) });
  if (!dryRun) run.write(run.checksFile, out);
  const { details: d, userWords: w } = out;
  console.log(`checks: details only before the cut ${d.headOnlyKept.length} of ${d.headOnly}; sentences ${w.kept} kept, ${w.partial} partial, ${w.lost} lost of ${w.sentences}; $0.00`);
}

async function report(c, run) {
  const needed = [run.summaryFile, run.checksFile, "grades.json", "sessions.json", ...PARTIES.map((p) => `answers-${p}.json`)];
  const missing = needed.filter((f) => !run.has(f));
  if (missing.length) { if (dryRun) return console.log(`report: needs ${missing.join(", ")}`); throw new BenchError(`Missing from run ${run.name}: ${missing.join(", ")}`); }
  const { messages } = await lib.sourceSession(c);
  const html = renderReport({ c, run, messages, summary: run.read(run.summaryFile), checks: run.read(run.checksFile),
    grades: run.read("grades.json").grades, sessions: run.read("sessions.json"), result: scores(c, run), tokens: tokens(run),
    answers: Object.fromEntries(PARTIES.map((p) => [p, run.read(`answers-${p}.json`)])) });
  if (!dryRun) run.write(run.reportFile, html);
  console.log(`report: ${run.file(run.reportFile)}, ${html.length} characters${dryRun ? ", not written" : ""}`);
  printTable([resultRow(c, run)]);
}

/** A readable copy of the session for the question writer; the terminal gets only positions and sizes. */
async function render(c) {
  const messages = await lib.getSessionMessages(c.sourceSessionId, { dir: c.cwd });
  if (!messages.length) throw new BenchError(`Run setup first: node bench.mjs setup ${c.name}`);
  const clip = (s, n) => (s.length > n ? s.slice(0, n) + `\n…[${s.length - n} more chars]` : s);
  const resultText = (r) => typeof r === "string" ? r : Array.isArray(r) ? r.map((b) => b.type === "text" ? b.text : `[${b.type}]`).join("\n") : JSON.stringify(r);
  const out = [`# Session ${c.sourceSessionId}\n\n${c.cutIndex === undefined ? "Messages are numbered [i].\n"
    : `Messages are numbered [i]. The CUT is before [${c.cutIndex}]: everything before it gets summarized; [${c.cutIndex}] onward is kept verbatim.\n`}`];
  let context = 0;
  console.log(`${messages.length} messages. Possible cuts: message, context tokens so far, prompt characters`);
  messages.forEach((m, i) => {
    if (i === c.cutIndex) out.push("\n\n======================== CUT: summary covers everything above; messages below are kept ========================\n");
    const content = m.message?.content;
    for (const b of typeof content === "string" ? [{ type: "text", text: content }] : content ?? []) {
      if (b.type === "text") out.push(`\n[${i}] ${m.type.toUpperCase()}:\n${m.type === "user" ? b.text : clip(b.text, 6000)}`);
      else if (b.type === "tool_use") out.push(`\n[${i}] TOOL CALL ${b.name}: ${clip(JSON.stringify(b.input), 1500)}`);
      else if (b.type === "tool_result") out.push(`\n[${i}] TOOL RESULT${b.is_error ? " (error)" : ""}: ${clip(resultText(b.content), 2500)}`);
    }
    const u = m.message?.usage;
    if (u) context = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0);
    if (i > 0 && isPrompt(m) && messages[i - 1].type === "assistant") console.log(String(i).padStart(5), String(context).padStart(8), String(textOf(m).length).padStart(6));
  });
  const file = path.join(c.dir, "session-rendered.md"), text = out.join("\n");
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) return console.log("session-rendered.md is up to date");
  if (fs.existsSync(file) && !flags.force) return console.log("session-rendered.md exists and differs; --force replaces it");
  lib.writePrivate(file, text);
  console.log(`written: session-rendered.md, ${text.length} characters`);
}

// ---------------------------------------------------------------- results

function scores(c, run) {
  const grades = run.read("grades.json")?.grades;
  if (!grades) return;
  const ids = Object.keys(grades).filter((id) => grades[id].fair !== false);
  const totals = Object.fromEntries(PARTIES.map((p) => [p, ids.reduce((sum, id) => sum + (grades[id][p]?.score ?? 0), 0)]));
  const gap = totals.original - totals.keptOnly;
  return { fair: ids.length, totals, recovered: gap > 0 ? Math.round((100 * (totals.summarized - totals.keptOnly)) / gap) : null,
    wrong: ids.filter((id) => grades[id].summarized?.wrong).length };
}

/** Measured sizes; a run without them falls back to what the answer calls read, which differs, so it's marked ≈. */
function tokens(run) {
  const measured = run.read("tokens.json");
  const k = (n, mark) => (n == null ? "?" : `${mark}${Math.round(n / 1000)}k`);
  return measured ? { before: k(measured.before, ""), after: k(measured.after, "") }
    : { before: k(run.read("answers-original.json")?.inputTokens, "≈"), after: k(run.read("answers-summarized.json")?.inputTokens, "≈") };
}

const costs = (run) => Object.fromEntries([["summarize", run.summaryFile], ...PARTIES.map((p) => [`ask ${p}`, `answers-${p}.json`]), ["judge", "grades.json"]]
  .map(([step, f]) => [step, run.read(f)?.cost]));
const failedCosts = (run) => fs.readdirSync(run.file(".")).filter((f) => f.startsWith("failed-")).map((f) => run.read(f).cost);
const totalCost = (run) => [...Object.values(costs(run)), ...failedCosts(run)].reduce((sum, cost) => sum + (cost ?? 0), 0);
const isComplete = (run) => run.has("grades.json") && run.has(run.summaryFile) && PARTIES.every((p) => run.has(`answers-${p}.json`));

function resultRow(c, run) {
  const s = scores(c, run), t = tokens(run), summary = run.read(run.summaryFile);
  return { run: run.name, strategy: run.strategy, model: run.model, judge: run.judgeModel, cli: run.info?.claudeCode ?? c.claudeCode ?? "?",
    prompt: run.info?.promptSha.slice(0, 8) ?? "?", before: t.before, after: t.after,
    none: s?.totals.none ?? "-", kept: s?.totals.keptOnly ?? "-", summary: s?.totals.summarized ?? "-", original: s?.totals.original ?? "-",
    of: s?.fair ?? "-", recovered: s ? (s.recovered === null ? "n/a" : `${s.recovered}%`) : "-", wrong: s?.wrong ?? "-",
    "summary $": dollars(summary?.cost), "run $": dollars(totalCost(run)), time: summary ? `${Math.round(summary.ms / 1000)} s` : "-" };
}

function printTable(rows) {
  const keys = Object.keys(rows[0] ?? {});
  const width = keys.map((k) => Math.max(k.length, ...rows.map((r) => String(r[k]).length)));
  for (const line of [keys, ...rows.map((r) => keys.map((k) => String(r[k])))]) console.log(line.map((x, i) => x.padEnd(width[i])).join("  ").trimEnd());
}

function compare(c) {
  const rows = lib.listDirs(c.runsDir).map((name) => resultRow(c, describeRun(c, name)));
  if (!rows.length) return console.log("No runs yet.");
  printTable(rows);
  console.log("Scores are fair questions only, per party; recovered = (summary - kept) / (original - kept). Time is the summary call's.");
}

function status() {
  console.log(`data    ${lib.dataDir}\nclaude  ${lib.claudeBinary()} ${lib.claudeVersion()}, SDK ${lib.sdkVersion}\nconfig  ${lib.configDir}${providerNote()}\nstrategies  ${lib.listStrategies().join(", ")}`);
  for (const name of caseName ? [caseName] : lib.listCases()) {
    const c = lib.loadCase(name);
    console.log(`\n${name}: cut ${c.cutIndex ?? "not chosen"}, ${c.model}, ${fs.existsSync(lib.sessionFile(c, c.sourceSessionId)) ? "set up" : "not set up"} for ${c.cwd}`);
    for (const runName of lib.listDirs(c.runsDir)) {
      const run = describeRun(c, runName);
      const done = { summarize: run.has(run.summaryFile), build: run.has("sessions.json"), measure: run.has("tokens.json"), ask: PARTIES.every((p) => run.has(`answers-${p}.json`)),
        judge: run.has("grades.json"), checks: run.has(run.checksFile), report: run.has(run.reportFile) };
      console.log(`  ${runName}: ${Object.entries(done).map(([k, v]) => `${v ? "+" : "-"}${k}`).join(" ")}, ${dollars(totalCost(run))} so far`);
    }
  }
}
const providerNote = () => {
  const set = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN"].filter((name) => process.env[name]);
  return set.length ? ` (${set.join(", ")} set, so not simply the signed-in account)` : "";
};

/** Says what a run would call and roughly cost, then does it if asked to. */
async function runAll(c, run) {
  const todo = Object.entries(costs(run)).filter(([, cost]) => cost === undefined).map(([step]) => step);
  const past = lib.listDirs(c.runsDir).map((name) => describeRun(c, name)).filter(isComplete).at(-1);
  console.log(`run ${run.name}: ${todo.length} model calls left${todo.length ? ` (${todo.join(", ")})` : ""}`);
  console.log(`model ${run.model}, judge ${run.judgeModel}; sends the conversation to the account signed in at ${lib.configDir}${providerNote()}`);
  if (!todo.length) console.log("Nothing left to pay for. --new starts another run of this strategy.");
  else if (past) console.log(`rough cost: ${dollars(todo.reduce((sum, step) => sum + costs(past)[step], 0))} at API prices, from ${past.name} (${past.model})`);
  else console.log("rough cost: unknown, this case has no complete run. A 320k-token conversation cost about $6.");
  if (dryRun) console.log("dry run:");
  else if (!flags.yes) return console.log("Add --yes to go on.");
  if (!dryRun) await setup(c);
  for (const step of [summarize, build, measure, ask, judge, checks, report]) {
    // A size that can't be measured doesn't change the scores.
    if (step === measure) await step(c, run).catch((error) => console.log(`measure failed, going on: ${error instanceof BenchError ? error.message : error.name}`));
    else await step(c, run);
  }
  if (!dryRun) console.log(`total: ${dollars(totalCost(run))}`);
}

// ---------------------------------------------------------------- command line

const steps = { summarize, build, measure, ask, judge, checks, report, run: runAll };
const caseCommands = { setup, clean, render, compare };
try {
  lib.assertPrivate(lib.dataDir);
  lib.assertPrivate(lib.configDir);
  if (command === "status") status();
  else if (command === "prompt") process.stdout.write(lib.strategyPrompt(flags.strategy));
  else if (caseCommands[command]) await caseCommands[command](lib.loadCase(caseName));
  else if (steps[command]) {
    const c = lib.loadCase(caseName);
    lib.strategyPrompt(flags.strategy);
    await steps[command](c, openRun(c));
  } else throw new BenchError(`Usage: node bench.mjs <command> <case> [--strategy x] [--model m]. Commands: ${COMMANDS}`);
} catch (error) {
  // Anything else may quote session text, so only where it happened is printed.
  const known = error instanceof BenchError || error?.syscall;
  console.error(known ? error.message : `${error?.name ?? "Error"}\n${(error?.stack ?? "").split("\n").filter((l) => /^\s+at /.test(l)).join("\n")}`);
  process.exitCode = 1;
}

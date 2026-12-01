// Where things are, what may be written where, and the one function that calls Claude.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { CLAUDE_DEFAULT_SUMMARY_PROMPT } from "../../../packages/shared/src/compaction/prompts/claudeDefault.ts";
import { BenchError, readJson, readJsonl, sha } from "./util.mjs";

// These change which folder Claude reads or how long it thinks, so runs wouldn't be comparable.
for (const name of ["CLAUDE_CODE_PROJECT_DIR_NAME", "CLAUDE_CODE_EFFORT_LEVEL", "MAX_THINKING_TOKENS"]) delete process.env[name];

// --- the Agent SDK and the Claude binary ---
const sdkPath = createRequire(new URL("../../../apps/server/package.json", import.meta.url)).resolve("@anthropic-ai/claude-agent-sdk");
const { query, getSessionMessages } = await import(pathToFileURL(sdkPath));
export { getSessionMessages };
export const sdkVersion = readJson(path.join(path.dirname(sdkPath), "package.json")).version;

export function claudeBinary() {
  const candidates = process.env.T3_COMPACTION_CLAUDE
    ? [process.env.T3_COMPACTION_CLAUDE]
    : (process.env.PATH ?? "").split(path.delimiter).map((dir) => path.join(dir, "claude"));
  const found = candidates.find((file) => fs.existsSync(file));
  if (!found) throw new BenchError("No claude binary on PATH. Install Claude Code or set T3_COMPACTION_CLAUDE.");
  return found;
}
let cliVersion;
export const claudeVersion = () => (cliVersion ??= execFileSync(claudeBinary(), ["--version"], { encoding: "utf8" }).trim().split(" ")[0]);

// --- data, and the guard ---
export const dataDir = path.resolve((process.env.T3_COMPACTION_DATA || "~/dvl/t3code-compaction-data").replace(/^~(?=\/|$)/, os.homedir()));
export const configDir = path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"));

/** Symlinks resolved, also for a path whose last parts don't exist yet. */
function realPath(target) {
  for (let dir = path.resolve(target); ; dir = path.dirname(dir)) {
    if (fs.existsSync(dir)) return path.join(fs.realpathSync(dir), path.relative(dir, path.resolve(target)));
  }
}
/** Refuses a folder inside any T3 Code checkout, clone or worktree: that repo is public. */
export function assertPrivate(target) {
  for (let dir = realPath(target); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (["packages/contracts", "apps/server"].every((part) => fs.existsSync(path.join(dir, part)))) {
      throw new BenchError(`Refusing to keep private data inside a T3 Code checkout: ${dir}`);
    }
  }
}
/** Every file the bench writes goes through here: the data repo, or Claude's config folder. */
export function writePrivate(file, text, root = dataDir) {
  const real = realPath(file);
  if (!real.startsWith(realPath(root) + path.sep)) throw new BenchError(`Refusing to write outside ${root}: ${file}`);
  assertPrivate(real);
  fs.mkdirSync(path.dirname(real), { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${real}.tmp`, text, { mode: 0o600 });
  fs.renameSync(`${real}.tmp`, real);
}

// --- cases and strategies ---
const casesDir = path.join(dataDir, "cases");
export const listDirs = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort() : []);
export const listCases = () => listDirs(casesDir);

export function loadCase(name) {
  if (!listCases().includes(name)) throw new BenchError(`No case "${name ?? ""}" in ${casesDir}. Cases: ${listCases().join(", ") || "none"}`);
  const dir = path.join(casesDir, name);
  const active = path.join(dir, "questions-active.json");
  const questionsFile = fs.existsSync(active) ? active : path.join(dir, "questions.json");
  return {
    ...readJson(path.join(dir, "case.json")), name, dir, runsDir: path.join(dir, "runs"), source: path.join(dir, "source-session.jsonl"),
    // Getters: a new case has a session before it has questions.
    get questions() { return readJson(questionsFile).questions.filter((q) => !q.alsoInKept); },
    get questionsSha() { return sha(fs.readFileSync(questionsFile)); },
    // Claude finds a session by folder path. This folder can exist on every laptop, and it is in no
    // repo, so nothing about a project gets into the model's context.
    cwd: path.join(os.homedir(), ".t3code-compaction-bench", name),
  };
}

const strategiesDir = new URL("./strategies/", import.meta.url);
export const listStrategies = () => ["claude-default", ...fs.readdirSync(strategiesDir).filter((f) => /^[a-z0-9-]+\.md$/.test(f)).map((f) => f.slice(0, -3))];
/** claude-default is production's own text; any other strategy is strategies/<name>.md. */
export function strategyPrompt(name) {
  if (!listStrategies().includes(name)) throw new BenchError(`No strategy "${name}". Strategies: ${listStrategies().join(", ")}`);
  return name === "claude-default" ? CLAUDE_DEFAULT_SUMMARY_PROMPT : fs.readFileSync(new URL(`${name}.md`, strategiesDir), "utf8");
}

// --- sessions ---
/** Claude keeps a folder's sessions in <config>/projects/<real path, non-alphanumerics as "-">. */
export function sessionFile(c, sessionId) {
  const slug = realPath(c.cwd).normalize("NFC").replace(/[^a-zA-Z0-9]/g, "-");
  if (slug.length > 200) throw new BenchError(`${c.cwd} is too long: past 200 characters Claude hashes the folder name.`);
  return path.join(configDir, "projects", slug, `${sessionId}.jsonl`);
}

/** Puts an unchanged copy of a session where Claude finds it for the case's folder. */
export function installSession(c, sessionId, from) {
  const target = sessionFile(c, sessionId), bytes = fs.readFileSync(from);
  if (fs.existsSync(target) && !fs.readFileSync(target).equals(bytes)) throw new BenchError(`A different file is already at ${target}. Not overwriting it.`);
  fs.mkdirSync(c.cwd, { recursive: true });
  if (!fs.existsSync(target)) writePrivate(target, bytes, configDir);
  return target;
}

/** Claude's own reading of the source session, checked against case.json. */
export async function sourceSession(c) {
  const file = sessionFile(c, c.sourceSessionId);
  if (!fs.existsSync(file)) throw new BenchError(`The case isn't set up here. Run: node bench.mjs setup ${c.name}`);
  const messages = await getSessionMessages(c.sourceSessionId, { dir: c.cwd });
  if (messages.length !== c.messages) throw new BenchError(`Claude reads ${messages.length} messages; case.json says ${c.messages}.`);
  return { file, messages, rows: readJsonl(file) };
}

// --- model calls ---
const options = (c, { model, resume, at }) => ({
  ...(resume ? { resume, forkSession: true } : {}), ...(at ? { resumeSessionAt: at } : {}),
  persistSession: false, tools: [], maxTurns: 1, model, cwd: c.cwd, settingSources: [],
  strictMcpConfig: true, mcpServers: {}, pathToClaudeCodeExecutable: claudeBinary(),
});

/** A resumed session reports its saved cost plus the new call's, so the saved part has to come off. */
const savedCost = (file) => readJsonl(file).findLast((row) => row.type === "cost-state")?.totalCostUSD ?? 0;

/** One tool-less turn that saves no session. With `dryRun`, prints sizes and options instead. */
export async function call(c, { label, prompt, dryRun, ...target }) {
  if (dryRun) {
    console.log(`${label}: would send ${prompt.length} characters (sha ${sha(prompt).slice(0, 8)})\n  ${JSON.stringify(options(c, target))}`);
    return;
  }
  const started = Date.now();
  let text = "", result, actualModel, compacted = false, error;
  try {
    for await (const m of query({ prompt, options: options(c, target) })) {
      if (m.type === "assistant") for (const b of m.message.content) if (b.type === "text") text += b.text;
      if (m.type === "result") result = m;
      if (m.type === "system" && m.subtype === "init") actualModel = m.model;
      if (m.type === "system" && m.subtype === "compact_boundary") compacted = true;
    }
  } catch (thrown) { error = String(thrown); } // May quote the conversation, so it's only saved, never printed.
  const u = result?.usage ?? {};
  const total = result?.total_cost_usd, earlier = target.resume ? savedCost(sessionFile(c, target.resume)) : 0;
  const out = {
    ms: Date.now() - started, cost: total >= earlier ? total - earlier : total, usage: u, subtype: result?.subtype, isError: result?.is_error,
    inputTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
    model: target.model, actualModel, sdk: sdkVersion, claudeCode: claudeVersion(), promptSha: sha(prompt), error,
  };
  console.log(`${label}: ${Math.round(out.ms / 1000)} s, ${out.inputTokens} tokens in, $${(out.cost ?? 0).toFixed(2)}`);
  const failure = compacted ? "Claude compacted the session on its own"
    : error || out.subtype !== "success" || out.isError ? `Claude returned ${out.subtype ?? "no result"}${out.isError ? " (error)" : ""}` : undefined;
  return { ...out, text, failure };
}

/** The context size Claude reports for a session, without sending a message. */
export async function contextTokens(c, resume, model) {
  let release, timer;
  const hold = new Promise((resolve) => (release = resolve));
  const { tools: _tools, maxTurns: _maxTurns, ...rest } = options(c, { model, resume });
  const q = query({ prompt: (async function* () { await hold; })(), options: rest });
  const drain = (async () => { for await (const _ of q); })().catch(() => {});
  try {
    const timeout = new Promise((_, reject) => (timer = setTimeout(() => reject(new BenchError("Measuring timed out.")), 60_000)));
    return (await Promise.race([q.getContextUsage(), timeout])).totalTokens;
  } finally {
    clearTimeout(timer);
    release();
    q.close();
    await drain;
  }
}

// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off -- A standalone script run by hand, outside any Effect runtime.
// End-to-end compaction canary against the real SDK; never run by CI or `vp test` (costs cents).
// Env: CURSOR_API_KEY (else the SDK login), CURSOR_CANARY_MODEL (default: cheapest listed Claude,
// else composer-2.5), CURSOR_CANARY_KEEP=1 keeps the temp dirs.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { LocalAgentStore, ModelSelection, SettingSource } from "@cursor/sdk";

import { loadCursorSdk, loadCursorSqlite } from "../src/server/sdk.ts";
import { compactAgent, type Summarizer } from "../src/server/compaction/compact.ts";
import {
  type CheckpointState,
  fingerprintAgent,
  inspectAgent,
  platformFor,
} from "../src/server/compaction/format.ts";
import { nativeSummarizer, promptSummarizer } from "../src/server/compaction/summarizers.ts";

type StoreKind = "jsonl" | "sqlite";
const sdk = loadCursorSdk();
const LOCAL = { settingSources: [] as SettingSource[], autoReview: false };

async function openStore(kind: StoreKind, stateRoot: string, cwd: string) {
  if (kind === "jsonl") {
    return {
      store: new sdk.JsonlLocalAgentStore(stateRoot) as LocalAgentStore,
      dispose: async () => {},
    };
  }
  const store = await loadCursorSqlite().SqliteLocalAgentStore.open({
    workspaceRef: cwd,
    stateRoot,
  });
  return { store: store as LocalAgentStore, dispose: () => store.dispose() };
}

// Child mode: resume a compacted agent in a fresh process, ask, then send one more turn.
if (process.argv[2] === "child") {
  const input = JSON.parse(process.argv[3] ?? "{}") as {
    kind: StoreKind;
    stateRoot: string;
    cwd: string;
    agentId: string;
    model: ModelSelection;
    prompts: string[];
  };
  const { store, dispose } = await openStore(input.kind, input.stateRoot, input.cwd);
  const agent = await sdk.Agent.resume(input.agentId, {
    model: input.model,
    local: { ...LOCAL, cwd: input.cwd, store },
  });
  const replies = [];
  for (const prompt of input.prompts) {
    const result = await (await agent.send(prompt, { mode: "agent" })).wait();
    replies.push({ status: result.status, text: result.result ?? "", usage: result.usage ?? null });
  }
  await agent[Symbol.asyncDispose]();
  await dispose();
  console.log(JSON.stringify(replies));
  process.exit(0);
}

const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
const check = (name: string, ok: boolean, detail = "") => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` - ${detail}` : ""}`);
};

process.on("unhandledRejection", (reason) => {
  console.error("warning: unhandled rejection from the SDK:", reason);
});
const deadline = setTimeout(() => {
  check("finished within 20 minutes", false);
  process.exit(1);
}, 20 * 60_000);

const sdkPackage = NodePath.join(
  NodePath.dirname(NodeModule.createRequire(import.meta.url).resolve("@cursor/sdk")),
  "../../package.json",
);
const sdkVersion = (JSON.parse(NodeFS.readFileSync(sdkPackage, "utf8")) as { version: string })
  .version;

async function pickModel(): Promise<ModelSelection> {
  const fromEnv = process.env.CURSOR_CANARY_MODEL?.trim();
  if (fromEnv) return { id: fromEnv };
  const ids = (await sdk.Cursor.models.list()).map((model) => model.id);
  const claude = ["claude-haiku", "claude-sonnet"]
    .map((family) => ids.find((id) => id.startsWith(family)))
    .find((id) => id !== undefined);
  return { id: claude ?? "composer-2.5" };
}

const hasCredentials =
  Boolean(process.env.CURSOR_API_KEY?.trim()) || NodeFS.existsSync(sdk.getDefaultSdkAuthPath());
console.log(`@cursor/sdk ${sdkVersion}, node ${process.version}`);
if (!hasCredentials) {
  check("credentials (CURSOR_API_KEY or ~/.cursor/sdk/auth.json)", false);
  process.exit(1);
}
const model = await pickModel();
console.log(`model ${model.id}`);

const FILLER = Array.from(
  { length: 400 },
  (_, i) => `Line ${i + 1}: inventory record, nothing to remember here, shelf ${i % 17}.`,
);
FILLER.splice(200, 0, "The secret word is PELICAN.");
const SOURCE_TURNS = [
  "Read notes.txt in full and tell me the secret word in it. Also remember: my cat is called ZORBA.",
  "Remember: my dog is called RUFUS. Just acknowledge briefly.",
  "Remember: my bird is called KIWI. Just acknowledge briefly.",
  "Remember: my fish is called NEMO. Just acknowledge briefly.",
];
const CUT_TURN = 2; // The KIWI prompt: turns 1-2 are summarized, 3-4 kept.
const FIXED_SUMMARY =
  "1. Primary Request and Intent:\n   The user asked me to read notes.txt; its secret word is PELICAN. " +
  "The user's cat is called ZORBA and their dog is called RUFUS. " +
  "The user also told me their favourite number is 1729.";
const SUMMARY_PROMPT =
  "Summarize our conversation so far so that the summary can replace it. Reply with text only and " +
  "do not use any tools. Keep every fact I asked you to remember and the secret word, exactly. " +
  "Put the summary, under 150 words, inside <summary></summary>.";
const QUESTION =
  "Without using any tools: what are the names of my cat, dog, bird and fish, what was the secret " +
  "word, and what is my favourite number, if you know it? One line.";
const SOURCE_FACTS = ["ZORBA", "RUFUS", "KIWI", "NEMO", "PELICAN"];

interface Pass {
  readonly name: string;
  readonly summarize: Summarizer;
  readonly facts: readonly string[];
}
const resume = { model, local: LOCAL };
const PASSES: Record<StoreKind, Pass[]> = {
  jsonl: [
    { name: "fixed", summarize: async () => FIXED_SUMMARY, facts: [...SOURCE_FACTS, "1729"] },
    { name: "prompt", summarize: promptSummarizer(SUMMARY_PROMPT, resume), facts: SOURCE_FACTS },
    { name: "native", summarize: nativeSummarizer(resume), facts: SOURCE_FACTS },
  ],
  sqlite: [
    { name: "fixed", summarize: async () => FIXED_SUMMARY, facts: [...SOURCE_FACTS, "1729"] },
    { name: "prompt", summarize: promptSummarizer(SUMMARY_PROMPT, resume), facts: SOURCE_FACTS },
  ],
};

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

async function runStore(kind: StoreKind, root: string) {
  const cwd = NodePath.join(root, "ws");
  const stateRoot = NodePath.join(root, "state");
  NodeFS.mkdirSync(cwd);
  NodeFS.writeFileSync(NodePath.join(cwd, "notes.txt"), `${FILLER.join("\n")}\n`);

  let opened = await openStore(kind, stateRoot, cwd);
  const source = await sdk.Agent.create({ model, local: { ...LOCAL, cwd, store: opened.store } });
  const runIds: string[] = [];
  for (const prompt of SOURCE_TURNS) {
    const run = await source.send(prompt, { mode: "agent" });
    const result = await run.wait();
    runIds.push(run.id);
    if (result.status !== "finished") throw new Error(`source turn ended ${result.status}`);
  }
  await source[Symbol.asyncDispose]();
  const sourceId = source.agentId;
  const platform = await platformFor(opened.store, cwd);
  const sourceInspected = await inspectAgent(opened.store, platform, sourceId);
  check(
    `${kind}: source passes the format check`,
    true,
    `${sourceInspected.messageIds.length} messages`,
  );
  const sourceTokens = sourceInspected.state.tokenDetails.usedTokens;
  const before = await fingerprintAgent(opened.store, sourceId);

  const built: Array<{ pass: Pass; agentId: string }> = [];
  for (const pass of PASSES[kind]) {
    try {
      const seed = `canary-${kind}-${pass.name}`;
      const result = await compactAgent({
        store: opened.store,
        sourceAgentId: sourceId,
        runId: runIds[CUT_TURN] ?? "",
        headRunId: runIds.at(-1) ?? "",
        seed,
        summarize: pass.summarize,
      });
      check(`${kind}/${pass.name}: built and verified`, true, `cut at message ${result.cut}`);
      built.push({ pass, agentId: result.agentId });
      if (pass.name === "fixed") {
        const retry = await compactAgent({
          store: opened.store,
          sourceAgentId: sourceId,
          runId: runIds[CUT_TURN] ?? "",
          headRunId: runIds.at(-1) ?? "",
          seed,
          summarize: () => Promise.reject(new Error("unexpected summary call")),
        });
        check(
          `${kind}/${pass.name}: retry reuses the agent`,
          retry.reused && retry.agentId === result.agentId,
        );
      }
    } catch (cause) {
      check(`${kind}/${pass.name}: built and verified`, false, errorText(cause));
    }
  }
  // The child opens the store itself; one open store per process keeps SQLite simple.
  await opened.dispose();

  for (const { pass, agentId } of built) {
    try {
      const output = NodeChildProcess.execFileSync(
        process.execPath,
        [
          import.meta.filename,
          "child",
          JSON.stringify({
            kind,
            stateRoot,
            cwd,
            agentId,
            model,
            prompts: [QUESTION, "Thanks. Reply with just OK."],
          }),
        ],
        { encoding: "utf8", timeout: 5 * 60_000, stdio: ["ignore", "pipe", "inherit"] },
      );
      const replies = JSON.parse(output.trim().split("\n").at(-1) ?? "[]") as Array<{
        status: string;
        text: string;
      }>;
      const answer = replies[0]?.text ?? "";
      const missing = pass.facts.filter((fact) => !answer.toUpperCase().includes(fact));
      check(
        `${kind}/${pass.name}: resumed in a fresh process and recalled every fact`,
        replies.every((reply) => reply.status === "finished") && missing.length === 0,
        missing.length
          ? `missing ${missing.join(", ")}: ${answer.replace(/\s+/g, " ")}`
          : answer.replace(/\s+/g, " ").slice(0, 160),
      );
    } catch (cause) {
      check(`${kind}/${pass.name}: resumed in a fresh process`, false, errorText(cause));
    }
  }

  opened = await openStore(kind, stateRoot, cwd);
  const reopened = await platformFor(opened.store, cwd);
  for (const { pass, agentId } of built) {
    try {
      const after = await inspectAgent(opened.store, reopened, agentId);
      const state: CheckpointState = after.state;
      check(
        `${kind}/${pass.name}: after two more turns messageCountAtLastCompaction stays 3`,
        state.messageCountAtLastCompaction === 3,
        String(state.messageCountAtLastCompaction),
      );
      check(
        `${kind}/${pass.name}: usedTokens dropped below the source's`,
        state.tokenDetails.usedTokens < sourceTokens,
        `${state.tokenDetails.usedTokens} < ${sourceTokens}`,
      );
    } catch (cause) {
      check(
        `${kind}/${pass.name}: continued state passes the format check`,
        false,
        errorText(cause),
      );
    }
  }
  check(
    `${kind}: source agent unchanged`,
    (await fingerprintAgent(opened.store, sourceId)) === before,
  );
  await opened.dispose();
}

const roots: string[] = [];
for (const kind of ["jsonl", "sqlite"] as const) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), `t3-cursor-canary-${kind}-`));
  roots.push(root);
  try {
    await runStore(kind, root);
  } catch (cause) {
    check(`${kind}: canary ran`, false, errorText(cause));
  }
}
clearTimeout(deadline);
const failed = checks.filter((entry) => !entry.ok).length;
if (failed === 0 && process.env.CURSOR_CANARY_KEEP !== "1") {
  for (const root of roots) NodeFS.rmSync(root, { recursive: true, force: true });
} else {
  console.log(`temp dirs: ${roots.join(" ")}`);
}
console.log(
  `${failed === 0 ? "PASS" : "FAIL"} ${checks.length - failed}/${checks.length} checks, @cursor/sdk ${sdkVersion}, model ${model.id}`,
);
process.exit(failed === 0 ? 0 : 1);

// Prompt-cache behaviour for summary calls on a large head agent. Usage: node sdk-probe-5-cache.mjs <rootDir>
// Builds a source agent of ~50k tokens (file reads), then measures cache reads for:
//   a) the source itself continuing (reference), b) prompt strategy on a head agent,
//   c) cursor-native on a head agent, d) the compacted agent's first turn.
import { CLAUDE_DEFAULT_SUMMARY_PROMPT } from "../../../packages/shared/src/compaction/prompts/claudeDefault.ts";
import { MODEL, workspace } from "./sdk-common.mjs";
import { openStore, platformFor, findPrompt, summaryBlob, buildAgent, createIdleAgent, messageText } from "./sdk-compact-lib.mjs";
import { execFileSync } from "node:child_process";
import { writeFileSync, copyFileSync } from "node:fs";

const root = process.argv[2];
const cwd = workspace(`${root}/ws`);
const repo = "/Users/dimaunk/dvl/pingdotgg/t3code";
// Large, real files to read (about 10-15k tokens each).
const files = [
  "apps/server/src/orchestration-v2/ForkCompactionService.ts",
  "apps/server/src/orchestration-v2/Adapters/ClaudeForkCompaction.ts",
  "packages/contracts/src/orchestrationV2.ts",
  "packages/client-runtime/src/state/contextWindow.ts",
];
files.forEach((f, i) => copyFileSync(`${repo}/${f}`, `${cwd}/file${i + 1}.ts`));
const stateDir = `${root}/state`;
const store = openStore(stateDir);
const out = [];
const note = (k, v) => { out.push({ k, v }); console.log(k, JSON.stringify(v)); };
const child = (agentId, action, text = "") => JSON.parse(execFileSync("node", ["sdk-child.mjs", stateDir, cwd, agentId, action, text], { encoding: "utf8", timeout: 300_000 }).trim().split("\n").at(-1));
const usage = (r) => r.ok ? { in: r.usage?.inputTokens, cacheRead: r.usage?.cacheReadTokens, out: r.usage?.outputTokens } : r.error;

const source = await createIdleAgent({ store, cwd, model: MODEL });
note("t1 cat", usage(child(source, "send", "Remember: my cat is called ZORBA. Then read file1.ts in full and give a 2-line description.")));
note("t2 file2", usage(child(source, "send", "Read file2.ts in full and give a 2-line description.")));
note("t3 file3", usage(child(source, "send", "Read file3.ts in full (all of it, page through if needed) and give a 2-line description.")));
note("t4 dog", usage(child(source, "send", "Remember: my dog is called RUFUS. Then read file4.ts in full and give a 2-line description.")));
note("t5 bird", usage(child(source, "send", "Remember: my bird is called KIWI. Just acknowledge.")));

const platform = await platformFor(store, cwd);
const cs = platform.checkpointStore;
const ids = (await cs.loadLatest(source)).rootPromptMessagesJson;
const cut = await findPrompt(await cs.getBlobStore(source), ids, "RUFUS");
note("source messages / cut", { messages: ids.length, cut });

// a) Reference: the source continuing right away.
note("a) source continues", usage(child(source, "send", "Just say OK.")));

// b) Prompt strategy on a head agent.
const prompt = CLAUDE_DEFAULT_SUMMARY_PROMPT;
const headFor = () => buildAgent({ store, platform, cwd, model: MODEL, sourceId: source, messagesFor: (m) => m.slice(0, cut) });
const viaPrompt = child(await headFor(), "send", prompt);
const promptSummary = viaPrompt.result?.match(/<summary>([\s\S]*)<\/summary>/)?.[1]?.trim();
note("b) prompt strategy", { ...usage(viaPrompt), summaryChars: promptSummary?.length ?? 0 });
// b2) Same again on a second identical head: does a repeat hit the cache the first call created?
note("b2) prompt strategy, repeat", usage(child(await headFor(), "send", prompt)));

// c) cursor-native on a head agent.
const head3 = await headFor();
note("c) cursor-native", usage(child(head3, "summarize")));

// d) Compacted agent's first turn.
if (promptSummary) {
  const s = summaryBlob(promptSummary);
  const compacted = await buildAgent({ store, platform, cwd, model: MODEL, sourceId: source, extraBlobs: [s], messageCountAtLastCompaction: 3, messagesFor: (m) => [m[0], m[1], s.id, ...m.slice(cut)] });
  const r = child(compacted, "send", "Without tools: names of my cat, dog and bird?");
  note("d) compacted first turn", { ...usage(r), answer: r.result?.replace(/\s+/g, " ").slice(0, 120) });
}
writeFileSync(`${root}/results.json`, JSON.stringify(out, null, 2));

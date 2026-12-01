// Head agent + two summary strategies (prompt file in agent mode with refusing executors; Cursor native),
// then a compacted agent from each, checked for recall. Usage: node sdk-probe-4-strategies.mjs <rootDir>
import { CLAUDE_DEFAULT_SUMMARY_PROMPT } from "../../../packages/shared/src/compaction/prompts/claudeDefault.ts";
import { sdk, MODEL, workspace } from "./sdk-common.mjs";
import { openStore, platformFor, findPrompt, summaryBlob, buildAgent, messageText, createIdleAgent } from "./sdk-compact-lib.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";

const root = process.argv[2];
const cwd = workspace(`${root}/ws`);
const stateDir = `${root}/state`;
const store = openStore(stateDir);
const log = [];
const note = (k, v) => { log.push({ k, v }); console.log(k, typeof v === "string" ? v : JSON.stringify(v)); };
const child = (agentId, action, text = "") => JSON.parse(execFileSync("node", ["sdk-child.mjs", stateDir, cwd, agentId, action, text], { encoding: "utf8", timeout: 240_000 }).trim().split("\n").at(-1));

// 1. Source agent, agent mode, one fact per turn.
const source = await createIdleAgent({ store, cwd, model: MODEL });
for (const p of [
  "Read notes.txt and tell me the secret word. Also remember: my cat is called ZORBA.",
  "Remember: my dog is called RUFUS. Just acknowledge briefly.",
  "Remember: my bird is called KIWI. Just acknowledge briefly.",
  "Remember: my fish is called NEMO. Just acknowledge briefly.",
]) { const r = child(source, "send", p); note("source turn", r.ok ? r.status : r.error); }

// 2. Do refusing executors block a write?
const probeTarget = `${cwd}/should-not-exist.txt`;
const refusal = child(source, "send-refusing", "Create a file named should-not-exist.txt containing the word hello, then run `ls` in the shell.");
note("refusal test", { status: refusal.status, refused: refusal.refused, fileCreated: existsSync(probeTarget), reply: refusal.result?.slice(0, 200) });

// 3. Head agent: messages before the prompt mentioning KIWI (turn 3). The refusal-test turn is after it, so excluded.
const platform = await platformFor(store, cwd);
const srcBlobs = await platform.checkpointStore.getBlobStore(source);
const ids = (await platform.checkpointStore.loadLatest(source)).rootPromptMessagesJson;
const cut = await findPrompt(srcBlobs, ids, "KIWI");
note("source messages / cut", { messages: ids.length, cut });
const headFor = () => buildAgent({ store, platform, cwd, model: MODEL, sourceId: source, messagesFor: (m) => m.slice(0, cut) });

// 4a. Strategy prompt:claude-default, agent mode, refusing executors.
const prompt = CLAUDE_DEFAULT_SUMMARY_PROMPT;
const head1 = await headFor();
const viaPrompt = child(head1, "send-refusing", prompt);
const promptSummary = viaPrompt.result?.match(/<summary>([\s\S]*)<\/summary>/)?.[1]?.trim();
note("strategy prompt:claude-default", { status: viaPrompt.status, usage: viaPrompt.usage, refused: viaPrompt.refused, tools: viaPrompt.tools, summaryChars: promptSummary?.length ?? 0 });

// 4b. Strategy cursor-native on an identical head.
const head2 = await headFor();
const viaNative = child(head2, "summarize");
const h2 = await platform.checkpointStore.loadLatest(head2);
const h2Blobs = await platform.checkpointStore.getBlobStore(head2);
let nativeSummary;
for (const id of h2.rootPromptMessagesJson) {
  const { json, text } = await messageText(h2Blobs, id);
  if (json.providerOptions?.cursor?.isSummary) nativeSummary = text.replace(/^\[Previous conversation summary\]: Summary:\n?/, "");
}
note("strategy cursor-native", { status: viaNative.status, usage: viaNative.usage, summaryChars: nativeSummary?.length ?? 0 });

// 5. Compacted agents and recall.
const question = "Without using any tools: what are the names of my cat, dog, bird and fish, and what was the secret word?";
for (const [name, text] of [["prompt:claude-default", promptSummary], ["cursor-native", nativeSummary]]) {
  if (!text) { note(`compacted ${name}`, "no summary"); continue; }
  const s = summaryBlob(text);
  const compacted = await buildAgent({ store, platform, cwd, model: MODEL, sourceId: source, extraBlobs: [s], messageCountAtLastCompaction: 3, messagesFor: (m) => [m[0], m[1], s.id, ...m.slice(cut)] });
  const answer = child(compacted, "send", question);
  note(`compacted ${name}`, { status: answer.status, usage: answer.usage, answer: answer.result?.replace(/\s+/g, " ").slice(0, 220) });
}
writeFileSync(`${root}/summaries.json`, JSON.stringify({ promptSummary, nativeSummary }, null, 2));
writeFileSync(`${root}/log.json`, JSON.stringify(log, null, 2));

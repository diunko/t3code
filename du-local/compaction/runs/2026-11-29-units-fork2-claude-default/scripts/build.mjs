import { getSessionMessages } from "./sdk.mjs";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { SESSION, DIR, CUT_INDEX, RAW } from "./config.mjs";
const strategy = process.argv[2] ?? "claude-default";
const summary = JSON.parse(readFileSync(`summary-${strategy}.json`, "utf8"));
const body = summary.text.match(/<summary>([\s\S]*)<\/summary>/)?.[1]?.trim();
if (!body) throw new Error("no <summary> block in model output");
const msgs = await getSessionMessages(SESSION, { dir: DIR });
const keptStart = msgs[CUT_INDEX].uuid, leaf = msgs.at(-1).uuid;
const rows = readFileSync(RAW, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const byId = new Map(rows.filter((r) => r.uuid).map((r) => [r.uuid, r]));
// Kept chain: walk parents from the leaf back to the first kept message.
const chain = [];
for (let id = leaf; ; ) {
  const row = byId.get(id);
  if (!row) throw new Error(`chain broken at ${id}`);
  chain.unshift(row);
  if (id === keptStart) break;
  id = row.parentUuid;
}
const newSession = randomUUID();
const ids = new Map(chain.map((r) => [r.uuid, randomUUID()]));
const template = chain[0];
const summaryId = randomUUID();
const summaryEntry = {
  parentUuid: null, isSidechain: false, userType: "external", cwd: template.cwd, sessionId: newSession,
  version: template.version, gitBranch: template.gitBranch, entrypoint: template.entrypoint,
  type: "user", uuid: summaryId, timestamp: template.timestamp,
  message: { role: "user", content:
    "This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\nSummary:\n" +
    body + `\n\nIf you need specific details from before the summary (like exact code snippets, error messages, or content you generated), read the full transcript at: ${RAW}` },
};
const copied = chain.map((r) => ({
  ...r, uuid: ids.get(r.uuid), parentUuid: r.uuid === keptStart ? summaryId : ids.get(r.parentUuid) ?? null,
  sessionId: newSession, forkedFrom: { sessionId: SESSION, messageUuid: r.uuid },
  // Stored usage would make Claude report the pre-summary context size until the next request.
  ...(r.type === "assistant" && r.message?.usage ? { message: { ...r.message, usage: undefined } } : {}),
}));
const out = join(dirname(RAW), `${newSession}.jsonl`);
if (existsSync(out)) throw new Error("exists");
writeFileSync(out, [summaryEntry, ...copied].map((e) => JSON.stringify(e)).join("\n") + "\n");
// Verify with Claude's own reader.
const check = await getSessionMessages(newSession, { dir: DIR });
const expected = 1 + (msgs.length - CUT_INDEX);
const lastOk = byId.get(leaf) && check.at(-1)?.uuid === ids.get(leaf);
console.log(JSON.stringify({ newSession, file: out, chainEntries: chain.length, readerMessages: check.length, expected,
  firstIsSummary: check[0]?.uuid === summaryId, lastMapsToOriginalEnd: lastOk, summaryChars: body.length }, null, 2));
writeFileSync(`built-${strategy}.json`, JSON.stringify({ newSession, file: out }));

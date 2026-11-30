# 04 · The library and the canary

Cursor's agent state format is private and changes with SDK releases. Two pieces answer that:
- **a small library** that owns every write;
- **an on-demand canary** that a human or an agent runs (each morning, or after a Cursor or SDK
  update) to confirm the library still matches Cursor.

## The library

**Working name:** `packages/cursor-agent-compaction`. It depends only on `@cursor/sdk` (the version
T3 pins), and is testable without T3.

**It works through the SDK's public interfaces only:**
- `LocalAgentStore`: `agents`, `checkpoints`;
- `createAgentPlatform({ localStore }).checkpointStore`: `loadLatest`, `saveCheckpoint`,
  `getBlobStore`.

No protobuf decoding and no SQLite or JSONL parsing. The one private dependency is the shape of the
loaded state object (typed `unknown`), so the library checks it.

**Responsibilities:**
- **Check the format** before anything else, and refuse unless all of these hold:
  - the agent document's `latestCheckpoint.schemaVersion` is 1;
  - the state object has the known fields with the expected types (`rootPromptMessagesJson` an
    array of 32-byte ids, `turns`, `messageCountAtLastCompaction`, `tokenDetails`, …);
  - every message blob read parses as the known JSON shape (02), and `sha256(data) == id`.
- **List prompts:** for each user prompt, its index, `<user_query>` text and `requestId`.
- **Find a cut** for a given prompt. Refuse unless:
  - the match is unique and exact;
  - it's on a clean turn boundary (every `tool-call` before it answered before it);
  - it's after `messageCountAtLastCompaction`.
- **Build a head agent:** a temporary copy of the source holding only the messages before the cut.
- **Summarize through a strategy** (01 "The summary"). The library takes a
  `summarize(head) => Promise<string>` callback, or a strategy descriptor:
  - `prompt` kind: `head.send(promptText)` in normal agent mode, with no tool guard, then take the
    `<summary>` block (retry once if it's missing);
  - `native` kind: `head.summarize()`, then read the produced summary message and strip Cursor's
    wrapper.

  Delete the head agent afterwards.
- **Build the compacted agent:**
  - create a new agent;
  - copy the source's blobs;
  - add the summary blob (native shape, `isSummary`);
  - `saveCheckpoint` with system, context, summary and the kept ids, `messageCountAtLastCompaction =
    3`, and all turns.

  Retry-safe: given the same seed, find and reuse a verified result.
- **Verify:** `loadLatest` on the new agent, then check the message list and that the summary is
  shaped as expected.
- **Never modify the source agent.** Its document and checkpoint fingerprints are compared before
  and after.

**Gaps to close while building:**
1. **The default store kind** T3 actually uses (05 Q1). The library must work on that store (likely
   SQLite) as well as JSONL.
2. **Summary metadata.** Native summarizing also sets `summary` and `summaryArchives`. Decide
   whether a compacted agent needs them (05 Q3).
3. **Creating an empty agent.** `Agent.create` records a queued run, and closing the agent without a
   send leaves it marked busy (`activeRunId` set), so the next send fails with "already has active
   run" (03, probe 4). Either create through the store's `createAgent`, or clear the marker with
   `agents.update` right after creating.
3a. **Paging blob ids:** `checkpoints.list({ filter: { agentIds, cursor, limit } })`. The cursor goes
   *inside* the filter; outside it, it's silently ignored and the first page repeats forever. Use
   the SDK's helpers (`paginateCheckpointBlobIds`), and guard against a repeated page.
4. **Agent document fields:** `name`, `sdkMetadata` (including `blobEncryptionKey`) and timestamps,
   copied or set deliberately.
5. **Blob copying cost** for large agents: copy only blobs reachable from the kept state, or all of
   them? Measure first.

## Tests

- **Unit tests:** small fixture stores (JSONL, trimmed from probe output). Cover the format check
  (including refusals on edited fixtures), listing prompts, finding the cut, building and verifying.
  No network.
- **The canary,** against the real SDK and service.

## The canary

A script, never run in CI, with one command (for example `vp run cursor:canary`).

**Steps:**
1. **Environment:** SDK credentials (`~/.cursor/sdk/auth.json` or `CURSOR_API_KEY`); report the SDK
   version and the model. Default model: the cheapest Claude model available. Use a temporary
   workspace and an isolated store: JSONL, plus one run on SQLite.
2. **Source agent:** four turns with a file read, with facts planted in turns 1, 2 and 4.
3. **Compact at turn 3,** with a fixed summary text containing one fact found only there. Then a
   second pass with the summary written by Cursor, once that path exists.
4. **Check the state:** the library's format check and verification, and the source fingerprint
   unchanged.
5. **Resume** in a fresh process and ask about all planted facts, without tools.
6. **Continue one more turn,** and check that `messageCountAtLastCompaction` stays 3 and
   `tokenDetails.usedTokens` reflects the compacted size.
7. **Report:** one line per check, pass or fail, plus the versions. Exit non-zero on failure.

**Cost and time:** about a minute, a few cents.

**Later cases:**
- a large kept part (about 100k tokens);
- an agent created through T3's own adapter settings;
- a model switch (05).

## In T3

The Cursor adapter implements the compaction method from the Claude design using the library (list
prompts, find the cut, summarize, build, verify), and its first send resumes the prepared agent.
The rest of the T3 side is shared with the Claude implementation.

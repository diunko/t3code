# 04 · The library and the canary

Cursor's agent state format is private and changes with SDK releases. Two pieces answer that:
- **a small library** that owns every write;
- **an on-demand canary** that a human or an agent runs (each morning, or after a Cursor or SDK
  update) to confirm the library still matches Cursor.

## The library

**Built (2026-11-30)** as a self-contained module in
`packages/provider-cursor/src/server/compaction/`: `format.ts` (format check, refusals),
`compact.ts` (cut, head agent, build, verify, `compactAgent`), `summarizers.ts` (`promptSummarizer`,
`nativeSummarizer`). Plain async functions over `@cursor/sdk` (the version T3 pins); no T3 imports
beyond the package's SDK loader. Refusals are `CursorCompactionError` with a `reason`. Unit tests in
`compact.test.ts`; canary in `packages/provider-cursor/scripts/compaction-canary.ts`.

```ts
compactAgent({ store, sourceAgentId, runId, headRunId, seed, summarize }) // → { agentId, cut, reused }
compactedAgentId(seed)                                          // agent-<uuid>, deterministic
inspectAgent(store, platform, agentId, rootBlobId?)             // format check, latest or an earlier root
resolveCutByRun(store, base, runId)                             // cut index in the base
promptSummarizer(promptText, resumeOptions) / nativeSummarizer(resumeOptions)
fingerprintAgent(store, agentId)
```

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
- **Pin the base** to the fork point: the state `headRunId` recorded as its `latestCheckpointRef`,
  not the source's current state. Refuse when the source agent is gone, or the run has no end
  checkpoint or its root blob is missing. Everything below (cut, head, kept part, turns, token
  details, verification) reads the base, so the result doesn't depend on how far the source moved.
- **Find the cut by run** (01 "The cut point"): the run's start checkpoint gives the index; it must
  fall inside the base (the run is at or before the fork point), the run's `requestId` must be on
  the prompt there, and `base[2..cut)` must equal `start[2..cut)`. Refuse with no start checkpoint,
  on either check failing, or when the cut is inside an earlier summary of the base. (No prompt
  listing or text matching: T3 knows the run id.)
- **Build a head agent:** a temporary copy of the base holding only the messages before the cut.
- **Summarize through a strategy** (01 "The summary"). The library takes a
  `summarize(head) => Promise<string>` callback, or a strategy descriptor:
  - `prompt` kind: `head.send(promptText)` in normal agent mode, with no tool guard, then take the
    `<summary>` block (retry once if it's missing);
  - `native` kind: `head.summarize()`, then read the produced summary message and strip Cursor's
    wrapper.

  Delete the head agent afterwards.
- **Build the compacted agent:**
  - create a new agent;
  - copy the source's blobs (all of them, so later turns' blobs come along unused);
  - add the summary blob (native shape, `isSummary`);
  - `saveCheckpoint` with system, context, summary and the kept ids, `messageCountAtLastCompaction =
    3`, and all turns.

  Retry-safe: given the same seed, find and reuse a verified result.
- **Verify:** `loadLatest` on the new agent, then check the message list and that the summary is
  shaped as expected.
- **Never modify the source agent.** Its document and checkpoint fingerprints are compared before
  and after.

**Gaps closed while building:**
1. **Store kind:** works on SQLite (T3's default) and JSONL; both are unit-tested and canaried.
2. **`summary` and `summaryArchives`:** copied from the source state unchanged (clone), as the
   probes did. Still open whether anything needs them set for the new summary (05 Q3).
3. **Creating an empty agent:** `Agent.create({ agentId, local: { cwd, store } })` with no model runs
   offline (no key, no network). It still records a queued run; the library deletes that run row and
   clears `activeRunId`/`status`. Without that, `deleteAgent` also refuses ("active run … is not
   terminal").
3a. **Paging blob ids:** `paginateCheckpointBlobIds` is a helper for store *implementers* (it pages an
   in-memory array), not for callers. The library pages `checkpoints.list({ filter: { agentIds,
   cursor } })` itself and refuses a listing that repeats an item or a cursor.
4. **Agent document fields:** `Agent.create` sets a fresh `blobEncryptionKey`; `name` is copied from
   the source; `initialMode` is not set (sends pass their own mode).
5. **Blob copying:** all of the source's blobs are copied (and each re-hashed); not measured on a
   large agent yet (05 Q11).

**Retry safety:** the new agent's id is derived from the caller's seed (`Agent.create` accepts an
`agentId` and refuses an existing one). A retry that finds a verified agent under that id returns it
without summarizing; an unverified one is deleted and rebuilt. The head agent's id is derived from
the seed too, so a crashed run's head is deleted on the next attempt.

## Tests

- **Unit tests:** small fixture stores (JSONL, trimmed from probe output). Cover the format check
  (including refusals on edited fixtures), listing prompts, finding the cut, building and verifying.
  No network.
- **The canary,** against the real SDK and service.

## The canary

A script, never run in CI or by `vp test`: `vp run compaction:canary` in `packages/provider-cursor`
(`CURSOR_CANARY_MODEL` overrides the model, `CURSOR_CANARY_KEEP=1` keeps the temp dirs).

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

**Built (2026-11-30).** Three layers, each tested at its own level:
- **Library:** `compactAtForkPoint` wraps `compactAgent`. It reads the summary back from the built
  agent and estimates its context: the base's `tokenDetails.usedTokens` scaled by the share of
  message bytes kept (bytes / 4 when the base reports none). The fork's first turn reports the
  exact count. The source may have moved past the fork point; the base is still the fork point's.
- **Runner:** `CursorAgentSdkRunner.compactAgent` (optional, so test fakes needn't implement it)
  opens the SDK default SQLite store for the workspace (`SqliteLocalAgentStore.open({ workspaceRef:
  cwd })`), runs `compactAtForkPoint` with `promptSummarizer` or `nativeSummarizer`, and disposes the
  store. The summary call gets the thread's agent options (model, key, sandbox, setting sources)
  but no T3 MCP server.
- **Adapter:** `compactFork` (`compactForkSummaryKinds: ["prompt", "native"]`) and
  `attachPreparedFork`, as in 01 "How it plugs into T3".

**Store and concurrency.** The library writes to the same SQLite files T3's normal turns use, through
its own connection. That is safe because the SDK runs those files in WAL mode with a 5 s busy
timeout (03, "T3 integration"), and the library writes only new agents' rows and per-agent files;
it reads the source. The adapter closes the source's live agent first, as Claude does, so no run
writes the source meanwhile, and the library's before/after fingerprint refuses if anything did
during the build (a retry then succeeds, since the base is pinned).
Two T3 servers on one workspace remain Q6.

# 03 · Experiments

A dated log. Every claim in 02 traces to an entry here. Scripts and raw outputs are in
`../experiments/`. Probes use `composer-2.5` in ask mode unless noted. All SDK probes use isolated
JSONL stores in the scratchpad, never `~/.cursor/projects`.

## 2026-11-30 · CLI probe chat: storage layout

`cursor-agent -p --trust --mode ask --model composer-2.5 --output-format json "…"`, then `--resume`.
- **Turn 1:** `Glob` + `Read`, then the answer. Usage `inputTokens 17478`, `cacheReadTokens 21760`.
- **Turn 2 (resumed):** recalled both facts. `inputTokens 215`, `cacheReadTokens 13248`.
- **Files:** `~/.cursor/chats/<md5>/<id>/{store.db,meta.json}`, plus the transcript JSONL.
- **`store.db`:** `blobs(id,data)` and `meta(key,value)`; 34 blobs, all `id == sha256(data)`. The
  root lists 10 message blobs.
- **Transcript:** 7 lines, tool calls but no results.

Outputs: `experiments/turn1.json`, `turn2.json`.

## 2026-11-30 · CLI injection: does the model see messages T3 writes?

`experiments/inject-messages.py`:
1. Copy the chat to a new id.
2. Insert user, `tool-call` (`Read launch.txt`), `tool-result` ("launch code 9-ORCA-3 … not anyone
   named Bob") and assistant blobs after the system and context blobs.
3. Rewrite root `#1` and leave everything else byte for byte.

Resuming and asking without tools recalled "9-ORCA-3", "Bob" and "TEAL"; the model called the
injected read its own. `cacheReadTokens 12480`. Output: `experiments/inject-answer.json`.

## 2026-11-30 · Turn nodes and accounting (no model calls)

`experiments/storetool.py`, a read-only decoder:
- **Turn nodes** = prompt node + step nodes (reasoning text, tool calls, reply) + request id
  (equal to the CLI's `request_id`) + opaque token + tool-name list + turn UUID (matches root
  `#38`).
- **After the injected chat was resumed:** accounting 13,549 → 13,946 (recomputed); a 3rd turn node
  and UUID appended; 16 messages; `#10` unchanged at 2, so it isn't a turn count.

## 2026-11-30 · CLI `/summarize`

- **In print mode,** `/summarize` was sent to the model as an ordinary prompt: a normal reply, and
  the message list stayed full.
- **In the interactive UI,** driven through a pseudo-terminal (`experiments/drive-summarize.py`):
  - the message list became system, context, summary (3 messages), and turn nodes were unchanged;
  - new root field `#37 = 3`;
  - the summary is a user message starting `[Previous conversation summary]: Summary:` with Claude
    Code's nine sections, `providerOptions.cursor.isSummary = true`, and the mode reminder appended.
- **A following turn** recalled "Zorba" and "PELICAN", which existed only in the summary. `#37`
  stayed 3, and the context message was replaced.

## 2026-11-30 · Package and IDE code reading

- **CLI:** the chats folder is `join(configDir, "chats")` + `md5(resolve(workspace))`; transcripts
  feed `listRecentConversationsFromDisk`. `/summarize` is an interactive command (aliases
  compress, compact).
- **IDE:** no `store.db` or chats references. The `cursor-agent-exec` extension manages the IDE's
  own agent stores (sync, `importLocalAgentStoreIntoProject`, locks). `agent-transcripts` is used
  for path checks and bug-report bundles.
- **T3:** `packages/provider-cursor` uses `@cursor/sdk` 1.2.0: `Agent.create` / `resume` / `send`,
  `Cursor.auth.login`, and in text generation `SqliteLocalAgentStore.open({ workspaceRef,
  stateRoot })`. It passes `/compress` through.
- **SDK:**
  - default state root `~/.cursor/projects/<slug>/sdk-agent-store/<hash>`;
  - JSONL store files;
  - `LocalAgentStore` and `AgentCheckpointStore` interfaces;
  - `agent.summarize()`;
  - credentials at `~/.cursor/sdk/auth.json`.

## 2026-11-30 · SDK probe 1: agent state through the public API

`experiments/sdk-probe-1.mjs`, `sdk-inspect.mjs`. `JsonlLocalAgentStore` in the scratchpad, two turns.
- **Store files:** `agents.ndjson`, `checkpoints.ndjson` (base64 blobs, the same JSON messages as the
  CLI), `runs.ndjson`, `run_events.ndjson`.
- **`createAgentPlatform({ localStore }).checkpointStore.loadLatest(agentId)`** returns a decoded
  root with named fields: `rootPromptMessagesJson` (10), `turns` (2), `tokenDetails`,
  `messageCountAtLastCompaction`, `summary`, `summaryArchives`, `readPaths`, `mode`, `agentType`
  (`"ide"`), … The object has `clone()` and `toBinary()`.

## 2026-11-30 · SDK probe 2: native `agent.summarize()`

`experiments/sdk-probe-2-summarize.mjs`, `sdk-blobs.mjs`. Diff before and after:
- `rootPromptMessagesJson` 10 → 5: system, context, summary (`isSummary`), the next prompt, the
  reply;
- `turns` 2 → 3;
- new fields `summary` (a ref to a binary node), `summaryArchives` (1 ref) and
  `messageCountAtLastCompaction 3`.

The follow-up recalled ZORBA and PELICAN.

## 2026-11-30 · SDK probe 3: building a compacted agent with public interfaces only

`experiments/sdk-probe-3-compact.mjs`, `sdk-resume-ask.mjs`:
1. **Source agent A, 3 turns:** cat ZORBA plus `notes.txt` (PELICAN); dog RUFUS; bird KIWI.
2. **Cut:** the prompt containing RUFUS, message 6 of 10.
3. **New agent B:** `Agent.create`, nothing sent.
4. **Copy blobs:** all 35 of A's blobs into B, via `store.checkpoints.list` (paged ids) +
   `checkpoints.get` and `getBlobStore(B).setBlob(undefined, id, data)`.
5. **Summary blob:** Cursor's native shape, containing ZORBA, PELICAN and a fact found nowhere else,
   "favourite number 1729".
6. **State:** `state = loadLatest(A).clone()`; messages = system, context, summary, then A's
   messages from the cut on (7 in total); `messageCountAtLastCompaction = 3`; turns unchanged.
   `saveCheckpoint(B, state)` returned a new root and **updated B's `latestCheckpoint` itself**.
7. **Resume B in a fresh process:** "Cat Zorba, Dog Rufus, Bird Kiwi, Secret word Pelican,
   Favourite number 1729". All correct: summary-only facts and kept facts. Usage `inputTokens
   8692`, `cacheReadTokens 3904`.

**The snag:** the first resume, in the same process that built B, failed before its run started.
The error wasn't captured. It left B with `activeRunId` set and the run `queued`. Clearing it with
`store.agents.update({ agent: { …, activeRunId: null, status: "idle" } })` and resuming in a new
process worked. The likely cause is two store instances on the same files in one process (05).

## 2026-11-30 · SDK probe 4: summary strategies on a head agent

Scripts: `experiments/sdk-probe-4-strategies.mjs`, `sdk-compact-lib.mjs` and `sdk-child.mjs` (each
SDK action runs in a fresh process, with a 4-minute limit).
1. **Source agent:** 4 turns in agent mode: cat ZORBA plus `notes.txt` (PELICAN), dog RUFUS, bird
   KIWI, fish NEMO.
2. **Refusal test:** a send with `resourceProviderOptions` overriding the write, delete and shell
   executors (each throws), asking to create a file and run `ls`. **The write override was called,
   but the file was created, and `ls` ran (the shell override was never called).** Overrides don't
   reliably block.
3. **Head agent:** the source's first 8 of 19 messages (before the KIWI prompt).
4. **The `prompt:claude-default` strategy:** the head agent was sent Claude Code's prompt in agent
   mode, with no tool calls. `<summary>` was 5,011 characters. Usage: `inputTokens 9377`,
   `cacheReadTokens 2880`, `outputTokens 1231`.
5. **The `cursor-native` strategy:** `head.summarize()` on an identical head. The summary was 3,153
   characters (wrapper stripped).
6. **Compacted agents** built from each summary (system, context, summary, the source's messages
   from the cut on; `messageCountAtLastCompaction = 3`). Both recalled ZORBA, RUFUS, KIWI, NEMO and
   PELICAN. Recall-call cache reads: 2,880 (prompt) and 8,384 (native).

Outputs: in the scratchpad run folder (`summaries.json`, `log.json`).

**Two bugs found in the experiment code:**
- **`Agent.create` leaves a queued run.** Closing the agent without a send leaves `activeRunId` set,
  and the next send fails with "already has active run". This was the cause of probe 3's
  first-resume failure; it had nothing to do with processes. Clearing the marker with
  `store.agents.update` right after creating fixes it.
- **Paging.** `checkpoints.list` takes `cursor` and `limit` *inside* `filter`. Passed beside the
  filter, the cursor is ignored, and page 1 (50 ids) comes back forever. Probe 3 (35 blobs) never
  paged. Probe 4's first attempt looped for about 90 minutes rewriting the JSONL store, with no model
  calls. Now fixed, with a repeated-page guard and per-step time limits.

## 2026-11-30 · T3's Cursor store (a real T3 Cursor thread)

The thread is `b7234f6b…` (instance `cursor`, model `default`), with 4 runs: 1 failed, 3 finished.
Scripts: `experiments/sdk-t3-store.mjs` and `sdk-cut-by-run.mjs`, run on a **copy** of the store.
- **T3 records:** the provider thread's `nativeThreadRef.nativeId` = SDK agent id
  (`agent-99b505ff…`); each provider turn's `nativeTurnRef.nativeId` = SDK run id; assistant
  messages are `assistant:<runId>:1`.
- **Store:** `~/.cursor/projects/Users-dimaunk-t3-projects-ableton/sdk-agent-store/<hash>/`, which is
  SQLite: `index.db` (`agents` 1, `runs` 4, `run_events` 69) and `agents/agent-<hash>/store.db`.
- **Runs:** each run's `startCheckpointRef` is the previous run's `latestCheckpointRef`. The failed
  run and the first successful run have no start checkpoint.
- **Cut by run:** decoding a run's start root (`latest.constructor.fromBinary(bytes)`) gives 4 and 6
  messages for turns 3 and 4, exactly the index of each turn's prompt in the latest state.
  Positions 0–1 (system, context) differ; positions 2 onward are identical by id.
- **Request ids:** `runs.request_id` equals the prompt message's `providerOptions.cursor.requestId`
  for every finished run.
- **T3 prompts:** each `<user_query>` ends with T3's appended instructions
  (`…</pull_request_linking>`).

## 2026-11-30 · SDK probe 5: prompt cache on a large head

`experiments/sdk-probe-5-cache.mjs`. A source agent of about 51k tokens: 5 turns, 4 of them reading
large repo files, with facts in turns 1, 4 and 5. The cut was before turn 4 (message 32 of 40).
Usage below is `inputTokens` (which includes the cached tokens) and `cacheReadTokens`:

| Call | Input | Cache read |
|---|---|---|
| a) Source agent continuing | 51,652 | 51,584 |
| b) `prompt:claude-default` on a head agent | 48,540 | 3,904 |
| b2) Same, on a second identical head agent | 48,540 | 2,624 |
| c) `cursor-native` on a head agent | not reported (summarize runs return no usage) | |
| d) Compacted agent, first turn | 14,040 | 2,880 |

- **The cache doesn't carry across agents.** An identical prefix in a new agent, even an exact
  repeat, reads only about 3k tokens from cache. Within one agent, turns are about 99.9% cached.
  Likely cause: the regenerated system prompt and context hold agent-specific data.
- **Cost model:** the summary call reads the head uncached, once; the compacted agent's first turn
  reads the summary and kept part uncached, once; later turns cache normally.
- Recall on the compacted agent: ZORBA, RUFUS and KIWI, all correct. The prompt strategy's summary
  was 8,097 characters.

## 2026-11-30 · The library and the canary

The library (04) in `packages/provider-cursor/src/server/compaction/`, its unit tests, and
`scripts/compaction-canary.ts`.
- **Fixtures without the network:** `Agent.create({ local: { cwd, store } })` with no model makes no
  network call and needs no key. A hand-encoded root (field 1: message ids; field 5: empty token
  details) stored as a blob and pointed at by `agents.update` decodes through `loadLatest`, which
  hands back the state class; later states are clones saved with `saveCheckpoint`.
- **`Agent.create` accepts `agentId`** and throws "Agent … already exists" for an existing one. The
  library derives the compacted and head agent ids from the caller's seed.
- **Deleting an agent** (`platform.deleteAgent`, `Agent.delete`) refuses while the agent's active run
  isn't terminal, so the queued run `Agent.create` leaves must be cleared first.
- **`paginateCheckpointBlobIds`** pages an in-memory id array for store implementers; it doesn't
  list a store. The library pages `checkpoints.list` with the cursor inside `filter`.
- **Canary run** (`claude-haiku-5-5`, `@cursor/sdk` 1.2.0, node 24): 26/26 checks passed. Source of 4
  turns (turn 1 reads a 400-line `notes.txt`), cut at turn 3's prompt (message 8 of 12 on JSONL, 10 of
  14 on SQLite). Passes: fixed summary (with the summary-only "1729"), `prompt`, and (JSONL only)
  `native`. Each compacted agent resumed in a fresh process and recalled every planted fact (1729
  only with the fixed summary); after two more turns `messageCountAtLastCompaction` stayed 3 and
  `usedTokens` was about 11-12k against the source's 21k. The source's fingerprint was unchanged. The
  kept part held 11 signed reasoning blocks from Haiku, all accepted.

## 2026-11-30 · T3 integration (offline)

No model calls; read from the SDK bundle and checked in tests.
- **The default store's concurrency:** `@cursor/sdk` 1.2.0 opens `index.db` and each agent's
  `store.db` with `journal_mode = WAL`, `synchronous = NORMAL` and `busy_timeout = 5000` (the
  bundle's `initializeDriver`). A second `SqliteLocalAgentStore.open({ workspaceRef: cwd })` in the
  same process is an ordinary second connection: readers don't block, writers wait up to 5 s.
- **Default store location:** `getDefaultSdkStateRoot(workspaceRef)` is
  `<os.homedir()>/.cursor/projects/<slug>/sdk-agent-store/<sha256(workspaceRef)>`, the store an
  `Agent.create`/`resume` without `local.store` uses. The adapter's compaction opens exactly that,
  with the runtime policy's `cwd` as `workspaceRef` (the same `cwd` normal turns pass).
- **Head check:** 03 "T3's Cursor store" found each run's `startCheckpointRef` equal to the previous
  run's `latestCheckpointRef`, so an idle agent's `latestCheckpoint` is its last run's
  `latestCheckpointRef`. The adapter refused (`not-at-head`) unless the fork point's run was that
  run. Superseded on 2026-12-01 (below): the base is now the fork point's snapshot.
- **Through T3:** an orchestration test runs a Cursor-driver fork compaction through the outbox
  effect and the real Cursor adapter (fake SDK runner), then the fork's first send attaches the
  prepared agent and resumes it by id.

## 2026-12-01 · Pinning the base to the fork point (offline)

Unit tests in `compact.test.ts`, on JSONL and SQLite fixture stores; no model calls.
- **Hermetic:** compact at run 3 with the fork point at run 4, then continue the source two more
  turns. A retry with the same seed reuses the verified agent without summarizing. A fresh build
  with a new seed hands the summarizer the same head messages, and produces the same message list
  and the same root blob id (`latestCheckpoint`) as the build before those turns, and the same
  token estimate. The decoded fork-point root is a full state, so turns and token details come
  from the fork point too.
- **Refusals:** a chosen run after the fork point (`run-after-fork-point`), a fork-point run whose
  `latestCheckpointRef` is null or whose root blob was deleted (`no-fork-point-checkpoint`), and a
  deleted source agent (`agent-not-found`, shown in T3 as "The source Cursor conversation is no
  longer available").
- **Not checked on real data:** whether a failed or cancelled run always records a
  `latestCheckpointRef`.

## Related evidence from the Claude work

`du-local/compaction/runs/2026-11-29-units-fork2-claude-default/summarized-session.jsonl`: 11
thinking blocks with original signatures after a replaced prefix, accepted by Opus 5.5.

## Left behind on disk

- **CLI probe chats** under `~/.cursor/chats/53e4b1f8…/`: `46e69a24…` (the probe), `c3a1f87a…`
  (injected) and `70e5e51f…` (summarized).
- **SDK probes** in the scratchpad only.
- **SDK credentials** at `~/.cursor/sdk/auth.json`: a named, expiring key from `Cursor.auth.login`.

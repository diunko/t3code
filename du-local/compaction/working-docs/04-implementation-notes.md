# 04 · Implementation notes

Concrete pointers for implementing [02](./02-fork-and-compact-design.md). Line numbers are
approximate and drift; search by name. Items once marked **verify** now say what was found.

## Where it landed

- Contracts: `OrchestrationV2ForkCompaction` on the transfer, `thread.fork.compactUpTo`,
  `thread.fork-compaction.resolve` (client), `.complete` / `.fail` (internal), `cutMessageId` and
  `failureMessage` on the `compaction` turn item, `forkCompactionMarkerTurnItem` (one builder for
  server and clients), `ServerProvider.supportsPartialCompaction`.
- Orchestrator: `dispatchThreadFork` marks the compaction running and queues `fork.compact`;
  `dispatchForkCompaction` handles the three commands; `dispatchMessage` refuses sends while the
  pending fork's compaction isn't completed.
- `ForkCompactionService.ts`: walks the fork's lineage, finds the cut and head turns and the
  provider-thread chain, refuses what it can't pin, opens the source's session and calls the
  adapter, then dispatches the result. Failures are recorded at once rather than retried by the
  worker, since refusals are deterministic and the adapter already retries the summary once.
- `Adapters/ClaudeForkCompaction.ts`: pure resolution, planning, building and verification over
  parsed JSONL. `ClaudeAdapterV2` `compactFork` / `attachPreparedFork` do the I/O; the runner
  gained an optional `sessionMessages` (host or history worker) and the query an optional
  `contextTokens` (`getContextUsage`).
- `ProviderTurnStartService`: a completed compaction attaches the prepared session.
- `ProjectionStore`: the marker goes into both `buildVisibleTurnItems` and the timeline index.
  The counted fast path for filled local pages is skipped for compacted forks, since a count
  can't say whether the window holds the marker.
- `client-runtime`: transfer events rebuild or drop the marker row; the context meter uses
  `tokensAfter`.

- Web: the action in `TimelineUserMessageRow.tsx` with the cheap check in
  `forkCompaction.logic.ts`, the marker in `ForkCompactionMarkerRow.tsx`, the failed-summary
  banner in `ComposerForkCompaction.tsx`, send blocking in `ChatView.tsx`.

Generalized for Cursor (`du-local/compaction-cursor/working-docs/01`, "How it plugs into T3"):
- The adapter input carries `keptTurn` (the chosen message's own turn) besides `cutTurn` (the turn
  before it). Claude ignores it; Cursor cuts at its run.
- The send-time fork policy treated a compacted fork as a native fork, which needs
  `canForkThread`. `decideForkExecution` takes `preparedSession`, and `ensureNativeFork` is skipped
  for a prepared session; Claude decides as before.
- The handoff refusal in `ForkCompactionService` names "the agent", not Claude.
- The web check takes the driver: Claude checks the previous turn's cursor, Cursor checks that the
  message's own run follows an earlier run on the same provider thread.

Not done:
- Deleting a fork does not delete its prepared session file.
- Sidebar busy state (web and mobile): the sidebars read the thread shell, which carries
  `titleRegeneration` but no context transfers. It needs a thread field set alongside the
  transfer, like `titleRegeneration`. The marker in the thread shows progress meanwhile.
- Mobile shows the marker through its generic `compaction` divider ("Context compacted
  322k → 101k"); a failed marker shows no reason there, since mobile reads failures from
  `summary` and this one is in `failureMessage`.

## Working rules on this branch

- **Branch:**
  - Work on `du-local`, a personal branch rebased on `origin/main` and pushed to the `aibanana`
    remote.
  - One commit per feature, with a conventional title and the attribution line.
  - No pull request.
- **Scripts and data:**
  - `du-local/` holds committed notes, scripts and run data for these features.
  - Exclude it from the format, lint and unused-code checks the commit hook runs (`vp fmt`,
    `vp lint`, knip); do that in the first commit that touches it.
- **`AGENTS.md` applies.** In particular:
  - never write to `~/.t3/userdata`;
  - kill only PIDs you started;
  - run focused tests (`vp test run <files>`) and package-level `vp run typecheck`, never
    repo-wide checks.
- **The bench is not the feature.** `runs/` and the scripts in it are evaluation tooling only
  ([03](./03-evaluating-summaries.md)).

## From a T3 message to the cut cursor

- `OrchestrationV2Run.userMessageId` links a run to the message that started it. The chosen message
  X has run R.
- **The turn before X:** take the latest completed run before R that has a provider turn (skip
  `cancelled` runs that never started, and `rolled_back` runs). For that run's attempts, take the
  provider turn with `latestProviderTurnForAttempt(providerTurns, attemptId)` in
  `packages/contracts/src/orchestrationV2.ts`. Use the run's `activeAttemptId`: fork planning
  (`providerTurnForRun` in `Orchestrator.ts`) and native fork resolution use it. Rewind uses the
  checkpoint's attempt, which is the same attempt for a completed run.
- **Its cursor:** `claudeTurnCursor(turn)` in `ClaudeAdapterV2.ts` returns `nativeTurnRef.nativeId`
  unless it's synthetic. `null` means disabled.
- **Inherited X** (X is in the source thread's history, shown in a fork): the run and turn belong
  to the source thread, so read them from the source thread's projection. The fork's
  `thread.forkedFrom` gives the source thread and run.
- **Messages folded into a run** (steers, queued messages promoted to steers) have no run of their
  own. Offer the action only on messages that are some run's `userMessageId`. The web check
  reads the user item's `inputIntent`: only `turn_start` and `queued_turn` start a run; `steer`
  and `promoted_queued_to_steer` don't. The server requires a run whose `userMessageId` is X.

## Resolving the cursor in the current session

- **The current session:** the thread's active provider thread, `thread.activeProviderThreadId` →
  `nativeThreadRef.nativeId`. The session folder (`dir`) is the runtime policy's `cwd`, as in
  `forkThread`.
- **Direct hit:** the cursor equals an entry `uuid`.
- **Inherited:** Claude's fork copies carry `forkedFrom: { sessionId, messageUuid }`.
  - Look for an entry whose `forkedFrom.messageUuid` equals the cursor.
  - For a fork of a fork, the match is a copy of a copy. Follow the hops: the provider thread's
    `forkedFrom.providerThreadId` names the session one level up. Resolve level by level, matching
    exactly at each step.
  - Fork of a fork: verified on real data up to three hops. Claude's fork rewrites `forkedFrom`
    to the immediate parent (session and copy uuid), so each level is one exact hop.
  - The session the cursor was recorded in is never read, only its copies; the transcripts are
    found by searching every project folder, since a worktree fork lives in another one.
- **Live chain:** check the resolved entry against `getSessionMessages(sessionId, { dir })`.
  `claudeHistoryWorker.ts` already wraps this call for custom config folders. It can still list
  messages from before a compaction boundary (seen on real data after a TUI partial compaction),
  so the raw walk below is what refuses those cuts.
- **The kept part:** walk the raw JSONL backwards by `parentUuid` from the live chain's last entry
  to the first entry after the cut. Raw rows keep attachments and tool results, which
  `getSessionMessages` drops.
- **Text confirmation:** the first user prompt after the cut must match X's `message.text`.
  - Normalize both: trim, and collapse runs of whitespace.
  - The Claude prompt may have extra content that T3 added when sending: attachments, contexts,
    skills (see `makeClaudeUserMessage` in `ClaudeAdapterV2.ts`). So require that the Claude
    prompt's text blocks *contain* X's normalized text, rather than equal it.
  - Verified on real threads: the raw message text fails for messages with inline images or
    contexts, because turn start sends `projectComposerContextForProvider(text, records)`, which
    rewrites `![name](t3-context://…)` to `[Image: name; ref=…]` and appends a `<t3_context>`
    envelope. Confirming against that same projection matched every eligible message. The check
    also requires the prompt to be the very next live-chain message after the cut.

## The summary call

- **Build the options with `makeClaudeQueryOptions`** (`ClaudeAdapterV2.ts`). Normal turns use it,
  so the system prompt, T3's MCP server, settings sources, agents and model options match, and so
  does the cache prefix.
- **Set:**
  - `resume: <session>` and `resumeSessionAt: <cut cursor>`;
  - `forkSession: true` and `persistSession: false`;
  - `maxTurns: 1`;
  - a `canUseTool` that always denies, with a message telling the model to reply with text.
- **Open through the query runner** (`ClaudeAgentSdkQueryRunner.open`), so protocol logging and the
  launch path are the usual ones.
- **The prompt:**
  - Move the text from `runs/2026-11-29-units-fork2-claude-default/scripts/strategy-claude-default.txt`
    into code, next to the adapter or in `packages/shared/src/claudeCompaction.ts`.
  - Extract the `<summary>…</summary>` block from the reply.
  - Retry once if it's missing or if the model attempted a tool call.
- **Cache:** expect a hit only if the source's `promptCacheExpiresAt` is in the future. That's the
  latest provider turn's `tokenUsage`, as used by `IdleCompaction.ts`.
- **Effort and model:** the source thread's current model selection.

## Building and verifying the session

Follow 01 §3. The spike's `runs/…/scripts/build.mjs` is a working reference.

- **Remove `message.usage` from copied assistant entries.** Otherwise Claude reports the
  pre-summary size until the next request, and may compact automatically right away.
- **Fixed session ID:** derive the new ID from the compaction request ID, for example a UUID v5. If
  a retry finds the file already there and it verifies, reuse it.
- **Write the file whole before using it:** write a temporary file in the same folder, then rename.
  Record the session ID in the transfer only after verification.
- **Verify:**
  - `getSessionMessages(new)` has length `1 + kept`;
  - the first message is the summary;
  - the last traces back through `forkedFrom` to the source's last chain entry.
- **Measure** with `getContextUsage` on a non-persisting resume (01 §3). If that fails, estimate
  from the summary length and the kept part, and let the first turn report the exact number.

## Attaching the session on first send

`ProviderTurnStartService.ts` is where native fork resolution calls `session.forkThread(…)`. When
the transfer has a completed compaction, build the provider thread the same way
`ClaudeAdapterV2.forkThread` does, but without calling `forkClaudeSession`:

- `makeProviderThread({ …, nativeThreadId: <new session>, forkedFrom: { providerThreadId: <source>, providerTurnId } })`;
- `nativeMetadata.forkHeadMessageId` set to the last kept entry's new ID. Rewind to the fork's
  start relies on it (`resolveClaudeRollbackResumeSessionAt`, case `"thread_start"`);
- `nativeMetadata.claudeAttachmentBudget` copied from the source provider thread, as `forkThread`
  does;
- add the session to `openedNativeThreads`, as `forkThread` does.

Expose this as an adapter method, for example `attachPreparedFork`, so `ProviderTurnStartService`
stays provider-neutral.

## State, meter and timeline

- **Context meter:** `packages/client-runtime/src/state/contextWindow.ts` estimates a fork's
  context from `transfer.sourceTokenUsage` while the transfer is `pending` or `native_fork`. With a
  completed compaction, return `tokensAfter` instead, or the fork shows the parent's full size until
  its first turn.
- **Marker:** a synthetic item in `buildVisibleTurnItems` (`ProjectionStore.ts`), built like
  `makeForkMarkerTurnItem`. Reusing the existing `"compaction"` turn item type with extra optional
  fields is cheaper than adding a new type. A new type means every exhaustive switch on web and
  mobile needs a case. Render it near `V2LifecycleRow` and the existing compaction row.
- **Sidebar busy state:** follow `titleRegeneration`. Web uses it in `SidebarThreadRow.tsx`, mobile
  in `thread-list-v2-items.tsx` and `ThreadNavigationSidebar.tsx`. Show the busy state when the
  thread's fork transfer has a running compaction.

## Entry point and the cheap client-side check

- **Where:** next to **Edit from here** in `TimelineUserMessageRow.tsx`. `useTimelineRewind.ts` and
  `MessagesTimeline.tsx` already pass `supportsConversationRollback`; pass the new
  `supportsPartialCompaction` the same way. Decide whether it also goes in the command palette and
  on mobile, per AGENTS.md's "Hit every surface".
- **Client check, for drawing the menu only.** Disable with a reason when any of these hold:
  - not a Claude thread;
  - X is the first message, or isn't a run's `userMessageId`;
  - the run before has no Claude cursor;
  - the run before isn't completed;
  - a provider switch lies between X and now;
  - a `"compaction"` item exists in any run from X's run onward (X is no longer in the live chain).

  The server repeats the full check when the user acts.

## Orchestration pieces

- **Effect worker:** add a case next to `provider-thread.rollback` in `EffectWorker.ts`. Failures
  dispatch the fail command when not `willRetry`, like rollback does. Attempts default to 5
  (`maxAttempts`), which is why the build must be safe to repeat.
- **Orchestrator:** in `dispatchThreadFork`, accept `compactUpTo`, validate the basics with no I/O,
  mark the transfer's compaction as running, and queue the effect. Add handlers for the complete and
  fail commands, which emit `context-transfer.updated`.
- **Send while running:** worktree setup queues sends behind a `preparing` run, which a fork
  doesn't have, so this refuses instead (see 02). A failed compaction blocks sends until the user
  retries or chooses full history; full history clears the compaction and the fork resolves as a
  plain fork.
- **Cleanup:** when a fork with a prepared, unused session is deleted, delete the session file.
  Look for where thread deletion triggers provider-side cleanup.

## Tests

- **Claude SDK fakes:** `ClaudeAdapterV2.testkit.ts`, `ClaudeAgentSdkQueryRunner.test.ts`,
  `ClaudeAdapterV2.test.ts`.
- **Fork flows:** `ThreadFork.execution.test.ts`, `ThreadForkService.test.ts`.
- **Cut resolution and the session builder:** pure functions over JSONL fixtures. Build the fixtures
  from small real sessions, trimmed and anonymized. Include forked sessions with `forkedFrom`.
- Drain the effect worker (`OrchestrationEffectWorkerV2.drain`); no sleeps or polling, per AGENTS.md.

## Manual check

On the dev server (`vp run dev`, dev data in `~/.t3/dev`):

1. Fork and compact a large Claude thread at a point in its inherited history. This costs one real
   summary call.
2. Confirm:
   - the marker goes through its states;
   - the meter shows the reduced size;
   - the first send uses the new session (its ID in the thread details card);
   - rewinding inside the fork still works.
3. Optionally score the result with the bench (03).

## User docs

Add a short paragraph to the "Compact long conversations" section of
`docs/user/providers-claude.md`: what the action does, that it creates a fork, and why some messages
can't be chosen (from before a provider switch or an earlier compaction).

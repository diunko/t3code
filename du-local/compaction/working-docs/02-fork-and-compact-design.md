# 02 · Design: "Fork and compact up to here"

Status: implemented on `du-local`; deviations from the first draft are marked **Built:**.
Background is in [01](./01-claude-partial-compaction.md). Code pointers are in
[04](./04-implementation-notes.md).

## Behavior

On a user message in a Claude thread, the user chooses **Fork and compact up to here**. T3 then:

1. **Opens a new fork thread straight away.** Its timeline is the source thread's history, as for
   any fork, with a **"Summarized up to here"** marker just before the chosen message.
2. **Compacts in the background.** It summarizes everything before that message and builds a new
   Claude session: the summary, followed by verbatim copies of the chosen message and everything
   after it. While this runs, the marker shows "Summarizing…" with the elapsed time, and the
   sidebar shows the thread as busy.
3. **When it's done, updates the marker.** It shows the token counts (for example 322k → 101k) and
   a folded summary to read. Transcript mode shows the summary expanded. The messages above the
   marker are dimmed, since they are now represented by the summary.
4. **Uses the prepared session on the fork's first message.** There is no extra wait.

The source thread and its Claude session are never modified. Undo means deleting the fork.

**Forking rather than compacting in place:**
- The original stays intact, and the two threads can be compared side by side.
- There's no need to swap a live thread's session.
- T3's fork machinery already handles forking an idle thread.

Compacting in place can come later; the cut-point rules below apply to it unchanged.

**Scope:** Claude only. Other providers don't offer the action. **Built:** Cursor too, on the
same T3 side (`du-local/compaction-cursor/working-docs/01`). It's a service method, so an MCP
tool can use it later.

## What the user means

"Compact up to message X" in thread T means: **in this line of work, replace everything before X
with a summary, and keep X and everything after it verbatim.** It's not a rewind; nothing after X
is dropped.

This holds when X was inherited from a parent. Thread F was forked from P, and X is in the part of
F's timeline that came from P. The kept part then runs from X through the rest of P's history up to
the fork point, and on through all of F's own messages. This is the common case: a fork carries the
parent's long history, which is what the user wants to shrink.

## The cut point, fail-closed

The action works only when T3 is certain which Claude message the cut falls after. Otherwise it's
disabled, with the reason as a tooltip. No guessing, and no fuzzy matching on its own.

The cut is **the last Claude message of the turn before X**: the `nativeTurnRef` cursor T3 records
on every provider turn (01 §3). Rewind and fork already depend on it.

The action is enabled on X only if all of these hold:

1. **Exact resolution.** The cursor is found in T3's current Claude session, either:
   - **directly**, as an entry `uuid`, when X's turns ran in this session; or
   - **through `forkedFrom`**, when X was inherited. Copies made by Claude's fork record
     `forkedFrom.messageUuid`, the ID of the original. Follow one hop per fork level, guided by T3's
     provider-thread `forkedFrom` records.

   Exact ID matches only.
2. **In the live chain.** The resolved entry is in `getSessionMessages` for this session, Claude's
   own reader. This rules out branches abandoned by rewinds.
   **Built:** on real data `getSessionMessages` still listed messages from before a compaction
   boundary. The guard for that case is the raw `parentUuid` walk from the head back to the cut:
   it stops at the boundary (`parentUuid: null`), and the request is refused.
3. **Independent confirmation.** In that chain, the first user prompt after the cut is X. Compare
   text after the normalization described in 04. This catches mistakes the ID path could make in
   ways we didn't foresee.
4. **A clean turn boundary.** The turn before X completed, so the cut falls between turns and never
   leaves a tool call without its result.
5. **Basic conditions.**
   - T is idle.
   - X isn't the first message (there'd be nothing to summarize).
   - The kept part isn't empty.

**What ends up disabled, correctly**, because the request can't be honored faithfully:
- messages from before a provider switch (Claude only received them as handoff text);
- messages from before an earlier compaction;
- turns without a recorded cursor (old or synthetic turns).

**Verified on real data.** In a fork of a fork-free parent, all 8 of the parent's turn cursors
resolved through `forkedFrom` in the fork's session. In each case the next prompt was the next
run's message. **Built:** a three-hop chain (fork of a fork of a fork) resolves too: each copy's
`forkedFrom` names the immediate parent session and that parent's copy, never the original, so
the resolver walks one exact hop per level. T3's provider-thread `forkedFrom` chain matched the
session chain one to one. On one real thread, every one of 71 eligible cut points resolved and
passed text confirmation, including messages with images, contexts and quotes.

The server checks these conditions when the user acts, not only when the menu is drawn. The menu
can use a cheaper check (see 04), but the server is the authority.

## How it fits orchestration

Each step reuses an existing pattern.

| Step | Mechanism | Precedent |
|---|---|---|
| Request | `thread.fork` with a new optional `compactUpTo: { messageId }`. The orchestrator stays pure: it emits `thread.created`, then `context-transfer.created` with the compaction marked running, and queues an outbox effect. | `dispatchThreadFork` in `Orchestrator.ts` already emits those two events and does no I/O. |
| Work | A new effect kind, for example `fork.compact`. `EffectWorker` calls the Claude adapter to resolve the cut, summarize, build and verify, then dispatches a result command: `context-transfer.compaction.complete` or `.fail`. | `provider-thread.rollback` is an adapter operation outside any run, with failures reported back through `checkpoint.rollback.fail`. `thread-title.generate` is a model call outside a run. |
| State | The fork's transfer record holds the compaction state, and projections stream it to every client. | The thread fields `titleRegeneration`, `rollbackRequestId` and `rollbackFailure`, which web and mobile sidebars already show. |
| First send | Fork resolution in `ProviderTurnStartService` (where `session.forkThread` is called today) gets a branch: when a compacted session is ready, attach it as the fork's provider thread instead of calling `forkThread`. | The existing native-fork and portable-handoff branches in the same place. |
| Sending while it runs | **Built:** dispatch refuses the send with a reason, and the composer is blocked until the summary is ready. | Worktree setup queues sends behind a `preparing` run; a fork has no run to queue behind, and queuing would need new hold-and-release machinery in `message.dispatch`. |

This departs on purpose from "forks resolve lazily", which exists to avoid wasted work. Here the
user explicitly asked for the result, and wants to read the summary before sending.

### Contracts

- **Capability:** `ServerProvider` gains `supportsPartialCompaction?: boolean`, next to
  `supportsConversationRollback`, which already gates "Edit from here". The Claude and Cursor
  providers set it. Old servers don't send it, so new clients hide the action. Without this flag, an old
  server would quietly ignore `compactUpTo` and make a plain fork.
- **Request:** `thread.fork` gains `compactUpTo?: { messageId }`.
- **State:** the transfer record gains an optional `compaction`:
  - running: `status`, `requestId`, `cutMessageId`, `tokensBefore`;
  - completed: adds `nativeSessionId`, `headMessageId`, `summary`, `tokensAfter`;
  - failed: adds `message`.

  These are additive optional fields, so old payloads still decode. **Built:** no timestamps of
  its own; the transfer's `updatedAt` marks when the current attempt started or settled.
- **Built:** internal commands `thread.fork-compaction.complete` / `.fail` report the result; the
  client command `thread.fork-compaction.resolve` with `choice: "retry" | "full_history"` is the
  way out of a failure. `context-transfer.updated` carries the new state.

### Adapter

A new method on the provider adapter's session runtime, next to `forkThread`, implemented only by
Claude:

- **Resolve and check the cut** per the rules above.
- **Close any live query on the source**, as `forkThread` does.
- **The summary call** uses the thread's own query options, so the cached prompt prefix matches,
  and refuses every tool call. See 01 §4 and 04. **Built:** `canUseTool` alone isn't enough:
  settings allow rules and a bypass permission mode skip it. The call also forces
  `permissionMode: "default"` and adds a `PreToolUse` hook that denies, neither of which changes
  the prompt.
- **Build the session and verify it** (01 §3). Remove `usage` from copied assistant entries.
- **Return** the new session ID, the summary text, the token counts, and the ID of the last kept
  entry (the fork's head).

### Timeline marker

The server builds a fork's visible timeline in `buildVisibleTurnItems` (`ProjectionStore.ts`): the
source's items up to the fork run, then the fork marker (`makeForkMarkerTurnItem`), then the fork's
own items. The compaction marker is a synthetic item made the same way. It's built from the
transfer's `compaction` state and inserted just before the item of the chosen message, X. Because
the cut was resolved from X's own run, the position is exact.

The marker has these states:
- running: static text with elapsed time; nothing that animates continuously;
- completed: token counts and the folded summary;
- failed: the message and **Retry**.

Dimming the inherited items above the marker is a small, optional addition.

## Failure and edge cases

- **The cut fails a check at execution time** (the thread changed since the menu was drawn): the
  compaction fails with that check's reason. No session is written.
- **The summary or build fails:** the marker shows the error and **Retry**. A send while it's
  failed does **not** quietly fall back to a full-history fork. The composer offers "Retry" or
  "Continue with full history"; the full-history option makes the fork a plain fork.
- **Server restarts or the effect retries:** it must be safe to run again. Derive the new session ID
  from the request ID, and reuse a file that already exists and verifies. The transfer only records
  the session ID after verification.
- **Source thread busy:** refused, like other fork-time operations.
- **Cost:** one summary call over the part before the cut. With a live cache it's cheap and quick;
  without one, it costs a full read. The menu item could show which case applies.

## Not in scope now

- Compacting in place.
- Choosing a strategy in the UI. The prompt is the baseline strategy from 01.
- Bringing the evaluation tooling ([03](./03-evaluating-summaries.md)) into the app.
- Cutting inside history the source thread received through a provider switch or before an
  earlier compaction. These are disabled by design.

## Tests

The lowest layer that fails for each:

- **Cut resolution:** with fixture session JSONL, covers a direct hit, one `forkedFrom` hop, two
  hops, a point before a compaction boundary (refused), a missing cursor (refused), and a text
  mismatch (refused).
- **Session builder:** remapping, `forkedFrom`, usage removed, the kept chain through attachments
  and tool results.
- **Orchestrator:** a fork with `compactUpTo` emits the thread, the transfer and the effect. The
  complete and fail commands update the transfer.
- **First-send resolution:** a ready compaction attaches the prepared session; a running one waits;
  a failed one refuses unless the user chose full history.
- **Projection:** the marker's position among inherited items.

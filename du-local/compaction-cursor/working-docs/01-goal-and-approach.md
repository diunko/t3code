# 01 · Compacting Cursor threads: goal and approach

A living set of documents, updated as research and implementation proceed. The earlier set, written
before we knew T3 uses the Cursor SDK, is in [`_archived/`](./_archived/).
- [02](./02-cursor-state-format.md): the state format.
- [03](./03-experiments.md): the experiment log.
- [04](./04-library-and-canary.md): the library and the canary.
- [05](./05-open-questions-and-next-steps.md): open questions and next steps.

The Claude version of this feature is designed and built (`du-local/compaction/working-docs/`).
Its 02 is the T3-side design (fork, background compaction, marker, fail-closed cut point), and this
work reuses it unchanged.

## Goal

**"Fork and compact up to here"** for T3 threads on the **Cursor** provider: everything before a
chosen user message is replaced by a summary, and that message and everything after it are kept
exactly as they were, in a new fork. The source thread and its Cursor agent are never modified.

## Constraints

- **Full fidelity after the cut.** Kept messages are reused as they are, tool calls and results
  included. Only the summary is lossy.
- **Anthropic models only, for now.** Switching model families on a compacted agent is a follow-up
  (05).
- **Fail-closed.** Anything that depends on Cursor's private format is checked first, and anything
  unfamiliar is refused.
- **Only new agents are written.** Existing agents are only read.
- **Same vendor and billing.** The summary is written through Cursor, with the thread's own model.

## How T3 talks to Cursor

T3's Cursor provider (`packages/provider-cursor`) uses the official **`@cursor/sdk`** (1.2.0), not
ACP and not the `cursor-agent` CLI:
- **Agents:** `Agent.create` / `Agent.resume` / `agent.send`.
- **Agent state:** a **local agent store** (`LocalAgentStore`), kept by default under
  `~/.cursor/projects/<workspace slug>/sdk-agent-store/<hash>/`.
- **Sign-in:** Settings → Providers → Cursor, through `Cursor.auth.login`. The key lives in T3's own
  secret store.

The `cursor-agent` CLI keeps its chats elsewhere (`~/.cursor/chats/`). Its format turned out to be
the same, so the CLI probes in 03 still apply, but T3 never touches CLI chats.

## Approach

A Cursor agent's state is a set of content-addressed blobs (JSON messages plus binary structure
nodes) and a **checkpoint**: a root node naming the ordered message list sent to the model, the
turn history shown to the user, context accounting and more (02). The SDK exposes this through
public interfaces:
- `createAgentPlatform({ localStore }).checkpointStore`, with `loadLatest`, `saveCheckpoint` and
  `getBlobStore`;
- the store's `agents` and `checkpoints` collections.

**Cursor's own summarizing** (`agent.summarize()`, or `/summarize` in the CLI) leaves the state as:

```
messages: [system, context, summary (isSummary), …messages after the summary]
messageCountAtLastCompaction: 3
turns:    [every original turn, kept for display]
```

**A compacted agent is that same state, with the original kept messages after the summary.**
Verified end to end through the SDK's public interfaces only (03, "SDK compaction"):

1. **Load the base:** the source agent's state at the fork point, and its blobs. That's the root the
   fork point's run recorded (`run.latestCheckpointRef`), decoded with the loaded state's own class
   (`loadLatest(...).constructor.fromBinary`), not the agent's current state. Cursor state is
   content-addressed and append-only, so that root stays readable after the source moves on (03).
   The result is therefore **hermetic**: the same however far the source thread has continued, so
   a failed compaction can be retried after the user goes on in the source.
2. **Find the cut:** the index of the chosen user prompt in the base's message list (fail-closed,
   below).
3. **Get a summary** of the part before the cut (below).
4. **Create a new agent** and copy the source's blobs into it (the blob store is per agent).
5. **Add the summary** as one user message blob shaped like Cursor's:
   `[Previous conversation summary]: Summary:\n…`, with
   `providerOptions: { cursor: { isSummary: true } }`.
6. **Save a checkpoint** whose message list is system, context, summary, then the kept messages
   unchanged, with `messageCountAtLastCompaction = 3` and all turns kept. `saveCheckpoint` also
   points the new agent at it.
7. **Verify** by reading it back (`loadLatest`). The canary also resumes it and checks recall.

The fork's first send in T3 then resumes the new agent (`Agent.resume`), as for any Cursor thread.

### The summary: pluggable strategies

The summary is written on a **head agent**: a temporary copy of the base holding only the
messages before the cut, built with the same technique. The model therefore reads the real earlier
messages, tool calls included, and the boundary is exact. The head agent is deleted afterwards.

How the text is produced is a **summary strategy**. Strategies are provider-neutral data, shared
with the Claude implementation (see "Strategies" below):
- **`prompt:<name>`:** our own prompt, from a file in the shared prompt library, sent as the next
  message to the head agent. The `<summary>` block is taken from the reply. The default is
  `prompt:claude-default` (Claude Code's own "summarize up to here" prompt).
- **`cursor-native`:** Cursor's server-side summarizer, `headAgent.summarize()`. It takes no
  options, so the prompt is Cursor's, invisible and not configurable. A baseline for comparison.

Whatever the strategy, the text is wrapped in Cursor's native shape:
`[Previous conversation summary]: Summary:\n<text>`, marked `isSummary`.

**The summary call runs in normal agent mode** with the thread's own tools, and **no tool guard**.
The prompt asks for text only. If the model does run a tool anyway, that's accepted: the workspace
is under git, and the agent runs sandboxed. A reply without a `<summary>` block is retried once,
then the compaction fails.

**Cost:** Cursor's prompt cache doesn't carry across agents (03, probe 5), so the summary call reads
the head uncached and the compacted agent's first turn reads its context uncached, once each. Later
turns cache normally. Tool settings don't change this.

(Rejected: refusing executors through `resourceProviderOptions`. In probe 4 the write override was
called but the file was still created, and the shell override was never called, so they don't
reliably block. `disallowedTools` would work, but isn't needed.)

### Strategies (shared with Claude)

```ts
// packages/shared/src/compaction/summaryStrategies.ts
export type SummaryStrategy =
  | { readonly id: "cursor-native"; readonly kind: "native" }
  | { readonly id: `prompt:${string}`; readonly kind: "prompt"; readonly prompt: string };
export const DEFAULT_SUMMARY_STRATEGY_ID = "prompt:claude-default";
```

- **Prompt texts** live in `packages/shared/src/compaction/prompts/`.
- **Each provider adapter declares which kinds it can run:** Claude runs `prompt`, Cursor runs
  `prompt` and `native`. An unsupported choice falls back to the default, and the fallback is
  logged.
- **Switching** is by the code-level default. The evaluation bench, or an explicit option, can pick
  a strategy per run.
- **The strategy id is recorded** on the fork's compaction state.

**Backporting to Claude** is part of this plan. Today `CLAUDE_FORK_COMPACTION_PROMPT` is a constant in
`apps/server/src/orchestration-v2/Adapters/ClaudeForkCompaction.ts`, sent by `ClaudeAdapterV2` on
the session resumed at the cut. It moves into the prompt library as `prompt:claude-default`, and the
adapter receives the resolved strategy instead.

### The cut point: by ID, with two independent checks

Verified on a real T3 Cursor thread (03, "T3's Cursor store"):

```
T3 message X → its provider turn (nativeTurnRef = Cursor run id)
  → run.startCheckpointRef: the conversation just before X;
    its message count is the cut index in the base
base = the fork point's run.latestCheckpointRef (the source as the fork saw it)
  → kept = base[cut..], summary head = base[0..cut)
  → check 1: run.requestId == base[cut].providerOptions.cursor.requestId
  → check 2: base[2..cut) equals start[2..cut) by blob id
    (positions 0–1, system and context, are regenerated every turn and excluded)
```

Refuse when:
- the source agent no longer exists ("the source Cursor conversation is no longer available");
- the fork point's run recorded no end checkpoint, or its root blob is gone;
- the run has no start checkpoint (a failed or the very first turn);
- the run came after the fork point (the base doesn't contain its prompt);
- either check fails;
- the cut falls before the base's `messageCountAtLastCompaction` (inside an earlier summary).

No text matching: T3 appends its own instructions to every Cursor `<user_query>`, so the text never
equals T3's message.

## How it plugs into T3

**Built (2026-11-30).** The T3 side is the Claude one, unchanged in shape: the fork with
`compactUpTo`, the `fork.compact` outbox effect, `ForkCompactionService`, the transfer's
`compaction` state, the marker, sends blocked while running, and first-send attach in
`ProviderTurnStartService`. Cursor's ServerProvider reports `supportsPartialCompaction: true`.

- **Which run is the cut.** The service still finds the turn before X (for Claude's cursor and the
  "previous turn completed" check) and now also passes X's own turn (`keptTurn`). Cursor uses
  `keptTurn.nativeTurnRef` (the SDK run id), and the fork point's turn (`headTurn`), whose run's
  end checkpoint is the base.
  Both must be on the source's current provider thread, otherwise the cut is refused: Cursor got
  that history as a handoff into a fresh agent.
- **Adapter `compactFork`:** closes the live agent, then calls the runner's `compactAgent` with
  the source agent id, the two run ids, the request id as seed, and the strategy (`prompt` →
  `promptSummarizer(strategy.prompt)`, `native` → `nativeSummarizer`). Returns the new agent id as
  `nativeThreadId`, the head run id as `headMessageId` (Cursor has no rollback to need more), the
  summary and the estimated `tokensAfter`. Library refusals become the failure message; a few
  common ones are reworded, the rest show the library's own text.
- **Adapter `attachPreparedFork`:** a provider thread whose `nativeThreadRef` is the new agent,
  `forkedFrom` the source. Later turns resume it like any Cursor agent.
- **Orchestrator:** Cursor can't fork natively, so the send-time fork policy would have chosen a
  portable handoff and refused the send. `decideForkExecution` takes `preparedSession`: a prepared
  compacted session resolves as `native_fork` without `canForkThread`, and `ensureNativeFork` is
  skipped for it. Claude, which can fork natively, decides the same as before.
- **Web check:** `deriveForkCompactionReasons` takes the driver. For Cursor it requires X's own run
  to be recorded and on the same provider thread as the run before it, i.e. not the agent's first
  run, which has no start checkpoint.
- **A compacted Cursor fork compacts again:** its agent's runs have start checkpoints (the first
  one starts from the compacted root), and the cut must be at or after the summary.

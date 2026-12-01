# 01 · Partial compaction of Claude sessions: what exists and what T3 can use

Goal: let a user compact a Claude thread **up to a chosen message**. Everything before that message
is replaced by a written summary, and the message and everything after it stay verbatim. When the
context fills up, Claude's automatic compaction summarizes the whole conversation at a moment the
user didn't choose, which often breaks the work. Compacting up to a point the user picks avoids
that.

This document records what Claude Code and the Agent SDK offer, and what we verified by
experiment. The feature design is in [02](./02-fork-and-compact-design.md). The evaluation method
is in [03](./03-evaluating-summaries.md).

Versions checked: Claude Code CLI 2.1.330, `@anthropic-ai/claude-agent-sdk` 0.3.316.

## 1. Claude Code has partial compaction, but only in its TUI

- In the interactive CLI, Esc Esc opens the rewind picker. Choosing a message offers
  **Summarize up to here** and **Summarize from here**.
- Internally, this is `partialCompactConversation(messages, index, context, …, { direction:
  "up_to" | "from", userFeedback })`. Its only caller is the TUI's message selector
  (`onSummarize` → `handleSummarize`).
- **No SDK or control-protocol request triggers it.** The SDK's `Query` methods include
  `interrupt`, `setModel`, `getContextUsage`, `rewindFiles` and others, but nothing like
  "summarize". `/compact [instructions]` always summarizes the whole conversation.
- The SDK can only *observe* a partial compaction after the fact: `SDKCompactBoundaryMessage`
  carries `compact_metadata.preserved_segment` and `preserved_messages`. `ClaudeAdapterV2`
  already handles both when a native compaction happens.

Workaround used before this feature: stop the thread's Claude process, run
`claude --resume <session id>` in the thread's folder, do the partial compaction in the TUI, exit,
and continue in T3. T3 resumes the same session, and the next turn's usage updates the context
meter. It works, but it's manual. Driving the TUI picker automatically was rejected: the picker
shows only prompt text and position, so mapping a T3 message to a picker row is fragile, even with
on-screen verification.

## 2. What a native "summarize up to here" writes

Observed in a session file after a real TUI partial compaction (422 messages summarized,
856k → 378k tokens, 97 seconds):

1. **A `system` / `compact_boundary` entry.** It has `parentUuid: null` and points to the old end
   with `logicalParentUuid`. Its `compactMetadata` holds:
   - `trigger: "manual"`, `preTokens`, `postTokens`, `messagesSummarized`;
   - `preCompactDiscoveredTools`: deferred tools that were loaded and should stay available;
   - `preservedSegment` (`headUuid`, `anchorUuid`, `tailUuid`) and `preservedMessages`
     (`anchorUuid` plus the ordered `uuids` of every kept message).
2. **The summary, as a `user` entry** flagged `isCompactSummary: true`, with
   `summarizeMetadata: { messagesSummarized, direction: "up_to" }`. Its text starts "This session
   is being continued from a previous conversation…", lists the tools used, then gives nine
   sections:
   - Primary Request and Intent
   - Key Technical Concepts
   - Files and Code Sections
   - Errors and fixes
   - Problem Solving
   - All user messages
   - Pending Tasks
   - Work Completed
   - Context for Continuing Work

   It ends with the path of the full transcript, for looking up details.
3. **Re-added state, as `attachment` entries:**
   - recently read files, read again from disk;
   - the deferred-tool, agent and skill listings, and MCP instructions;
   - the environment;
   - the model identity.
4. **The kept messages**, relinked after the summary. The old entries stay in the file; the loader
   starts from the boundary.

"All user messages" is the largest section, but it is a condensed list of quotes, not a full copy.
In the sample, 64 user entries (37k characters) became 16 quotes (5k characters):
- short prompts are kept verbatim;
- related prompts are merged;
- long prompts are cut with `…`;
- quote-replies become paraphrases.

The CLI's prompt for this mode was extracted from the binary. It is stored as
`packages/shared/src/compaction/prompts/claudeDefault.ts`, and it is the baseline strategy.

## 3. T3 builds the compacted session itself, through the SDK

Writing `compact_boundary` and `preservedMessages` by hand would copy Claude Code's internal
compaction format. Instead, T3 builds a **new, ordinary session**: one summary message, followed by
copies of the kept entries. The only entry T3 makes up is the summary, which is a plain user
message. Everything else is copied exactly, the same way the SDK's `forkSession` copies entries.

SDK pieces, all already used by `ClaudeAdapterV2` for rewind and fork:

| Need | SDK |
|---|---|
| The live message chain, resolved through branches and earlier compactions | `getSessionMessages(sessionId, { dir })` |
| Summarize the conversation as it stood at the cut, without touching the original | `query({ resume, resumeSessionAt: <last message before the cut>, forkSession: true, persistSession: false, maxTurns: 1 })` |
| Verify the result | `getSessionMessages` on the new session |
| Measure the new size without sending a message | `query({ resume: new, forkSession: true, persistSession: false })` with a prompt iterator that never yields, then `getContextUsage()`, then `close()` |
| Custom `CLAUDE_CONFIG_DIR` | the adapter's history-worker pattern (`runClaudeWorker`) |

### Finding the cut point by ID

T3 already records the last Claude message of every turn as the provider turn's `nativeTurnRef`.
The adapter's helper `claudeTurnCursor` reads it, and rewind and fork both rely on it. "Compact up
to user message X" therefore means: **cut after the cursor of the turn before X.** No position
counting or text matching is needed.

T3 doesn't keep Claude's IDs for user prompts, but nothing needs them. Copies made by
`forkSession`, and by our builder, record `forkedFrom: { sessionId, messageUuid }`, so original
IDs can be traced through forks.

### Building the session (verified)

- **Kept part:** walk `parentUuid` from the source session's last chain entry back to the first
  kept message, in the raw JSONL. That keeps attachments and tool results.
- **Copy each kept entry with:**
  - a new `uuid`, and `parentUuid` remapped (the first kept entry's parent becomes the summary);
  - a new `sessionId`;
  - `forkedFrom: { sessionId: <source>, messageUuid: <original uuid> }`;
  - **no `message.usage` on assistant entries** (see the gotcha below).
- **The summary entry:** a `user` entry with `parentUuid: null`. `cwd`, `gitBranch`, `version` and
  `entrypoint` are copied from the first kept entry. The content is:
  - the line "This session is being continued from a previous conversation that ran out of
    context. The summary below covers the earlier portion of the conversation.";
  - `Summary:` followed by the `<summary>` block from the model's reply;
  - a closing pointer to the source transcript's path.
- **Where it goes:** a new file in the same project folder as the source:
  `~/.claude/projects/<cwd-slug>/<new id>.jsonl`.
- **Check:** `getSessionMessages(new)` returns `1 + kept` messages; the first is the summary, and
  the last traces back through `forkedFrom` to the source's last message.

## 4. Gotchas found by experiment

- **Stored usage misreports the size.** Copied assistant entries carry the source's `usage`. Claude
  takes the context size from the latest stored usage, so the new session first reported 322k
  tokens, the pre-summary size. On a smaller-window model that could start an automatic compaction
  as soon as the session resumes. With `usage` removed, Claude counts the session itself and
  reports 101k, the right number.
- **Tools off means no cache hit.** The spike made the summary call with `tools: []`. That changes
  the prompt prefix, so it missed the prompt cache: 200k tokens were written to cache and none were
  read. The production call should use the thread's own model, tools and settings, refuse every
  tool call through the permission handler, keep the "text only" instruction, and retry once if no
  `<summary>` comes back. Claude's own partial compaction keeps the cached prefix the same way.
  - The cache only helps while the thread's cache is still alive: about 1 hour on subscriptions,
    5 minutes with API keys. `IdleCompaction.ts` already tracks `promptCacheExpiresAt`.
  - Keeping the tool definitions may also help understanding. Some T3 rules live in tool
    descriptions and MCP instructions, for example that delegate-task notices are automatic and
    the agent shouldn't poll. That hasn't been measured yet; see 03.
- **History with tool calls is accepted with tools off.** A history full of `tool_use` and
  `tool_result` blocks was accepted with `tools: []`.
- **`resumeSessionAt` must point at the kept turn's last chain entry.** See the SDK's
  `resumeDropsTurn` docs. Cutting before a user message, with the cursor of the previous turn,
  satisfies this.
- **Deferred tools.** Tools the agent loaded through search before the cut are visible in its
  history, but Claude's own compaction re-declares them (`preCompactDiscoveredTools`). Whether our
  sessions need the same hasn't been tested.

## 5. Related T3 code

- `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts`:
  - `forkThread`, `rollbackThread`, `resolveClaudeForkUpToMessageId`,
    `resolveClaudeRollbackResumeSessionAt`, `claudeTurnCursor`, `runClaudeWorker`;
  - `compact_boundary` handling, which emits the "Context compacted" turn item.
- `apps/server/src/claudeHistoryWorker.ts`: the SDK history calls, run in a separate process for
  custom config folders.
- `apps/server/src/orchestration-v2/IdleCompaction.ts` and `packages/shared/src/claudeCompaction.ts`:
  T3's existing whole-conversation `/compact` features.

# Compaction (du-local)

Personal feature work on the `du-local` branch: compacting a Claude thread **up to a chosen
message**. The summary replaces everything before the message; the message and everything after
stay verbatim. Committed on purpose, so the work can be re-evaluated later.

## Contents

- `working-docs/`
  - [01 · Partial compaction of Claude sessions](./working-docs/01-claude-partial-compaction.md):
    what Claude Code and the Agent SDK offer, how T3 builds a compacted session, and gotchas found
    by experiment.
  - [02 · Design: Fork and compact up to here](./working-docs/02-fork-and-compact-design.md): the
    built feature. Deviations made during implementation are marked **Built:**.
  - [03 · Evaluating summaries](./working-docs/03-evaluating-summaries.md): the question-based
    evaluation method and the baseline result.
  - [04 · Implementation notes](./working-docs/04-implementation-notes.md): code pointers.
  - [05 · Choosing the cut, and auto-compaction](./working-docs/05-choosing-the-cut-and-auto-compaction.md):
    a **parked** proposal with open questions.
- `runs/2026-11-29-units-fork2-claude-default/`: the first evaluation run. Scripts as they ran,
  questions, answers, grades, a review page (`report-claude-default.html`), and copies of the
  source and summarized sessions.

## Status (2026-11-30)

**Built:** "Fork and compact up to here", commit `61b4764e81` on `du-local`. It was implemented by
an agent from 02/04, then reviewed independently; two bugs were found and fixed. The commit
includes the code, the tests and updates to 02/04.
- Unit and orchestration tests pass, and the touched packages typecheck.
- **Not yet tested with a real Claude or a running app.** Manual steps are below.

**In progress when this was written:** the user restarted the dev server and couldn't find the
button.
- It lives on the user's own messages, not on assistant replies: in the hover actions next to
  "Edit from here" (pencil), as a two-arrows-inward icon titled "Fork and compact up to here".
- It's hidden entirely on steers and queued messages, and disabled with a reason on the first
  message.
- The running dev server was confirmed to serve this checkout, and `ClaudeProvider.ts` sets
  `supportsPartialCompaction: true`.
- If the button still doesn't show on a normal mid-thread message after a browser refresh, debug:
  - the client gate in `apps/web/src/components/ChatView.tsx`: `supportsPartialCompaction` from
    `conversationProviderStatus`, and `canOperateThread`;
  - `deriveForkCompactionReasons` in `apps/web/src/components/chat/forkCompaction.logic.ts`;
  - `ForkAndCompactButton` in `TimelineUserMessageRow.tsx`, which returns `null` when the message
    has no entry in the reasons map.

**Known gaps in the built feature:**
- No busy state in the sidebar (web or mobile) while summarizing. **Queued, after the Cursor
  integration lands:**
  - **Server:** a slim thread field, like `titleRegeneration`: `{ status: "running" | "failed",
    startedAt }`. Set while the fork's compaction runs or after it fails; cleared on completion.
  - **Sidebar:** the existing status pills show "Summarizing" (working icon, elapsed time, like
    "Setting up") or "Summary failed" (error, like a failed run).
  - **Completion:** the fork gets the normal unread dot.
  - **Source thread:** shows nothing.
  - **Mobile:** should follow through the shared status logic; verify.
- Sends are refused while summarizing, not queued.
- A deleted fork's prepared session file isn't deleted.
- On mobile there's no action, and a failed compaction shows without its reason.
- No timeout on the summary call. "Continue with full history" still works while it runs.
- Client-side check: on threads with paged-out history, the oldest loaded message is wrongly
  treated as the first.
- The summary shows as plain text, not Markdown, and messages above the marker aren't dimmed.

Not verified against a real Claude: the summary call, the cache hit, `getContextUsage`, and the
history-worker path for custom config folders.

**Housekeeping:** the implementing agents' worktrees have been removed. Everything is on
`du-local`.

## Manual test (dev server, real Claude thread)

1. Restart the dev server and refresh the browser tab.
2. Open an idle Claude thread with several user-typed messages; a fork of a fork is a good case.
   Hover a middle user message and choose **Fork and compact up to here**.
3. The app opens the new fork, with a "Summarizing…" marker just before that message. When it's
   done, the marker shows before → after tokens and a folded summary, and the context meter drops.
   A new `<id>.jsonl` appears next to the source session in `~/.claude/projects/<slug>/`.
4. Send a message, and ask about something from before the cut. The thread details card should
   show the new session ID.
5. Rewind inside the fork with "Edit from here", including on the first kept message.
6. Check the source thread and its Claude session are unchanged.

## Ideas noted elsewhere

- **Cursor at work.** Cursor has no official API for using a subscription from other tools, and
  community wrappers that reverse-engineer it are a terms-of-service and data-policy risk. Claude
  Code does support `ANTHROPIC_BASE_URL` pointing at an Anthropic-format LLM gateway, so a company
  gateway, an Anthropic API key, Bedrock or Vertex are the legitimate routes.
- **Cursor compaction inside T3.** T3 keeps the full conversation in its own database, so a lossier
  "fork and compact" for its Cursor provider is possible: summarize the head, then start a fresh
  Cursor session with the summary plus the recent messages replayed as text, as T3's provider
  handoff already does. Not explored further.

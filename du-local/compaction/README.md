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

**Built since: status where the user looks.** The marker sits just above the cut message, often
many unloaded turns up, so:
- **Fork divider:** the "Forked from conversation" row at the bottom of the fork adds the status:
  `Summarizing… 0:42`, `Summarized up to message N · 120K → 25.9K tokens · Show` (only the "after"
  size for Cursor), or `Summary failed · Retry`. **Show** pages history through the cut message
  with the citation paging loop (`loadHistoryThroughMessage` in `citationProcedure.ts`), then
  scrolls to the marker. N is the cut message's position among the user messages the fork
  carries, counted by `ForkCompactionService` across the fork's lineage (rolled-back runs and
  `/compact` prompts excluded) and stored as `compaction.cutMessageNumber`. Forks summarized
  before this say "Summarized earlier messages".
- **Sidebar (web and mobile):** a thread field `forkCompaction: { status: "running" | "failed",
  startedAt }`, set by the orchestrator when the fork is created or retried and when it fails,
  cleared on completion and on "Continue with full history". The status pills show
  "Summarizing" (working icon and elapsed time) or "Summary failed". Mobile has its own status
  logic (`threadListV2.ts`), updated the same way.
- **Notifications (web and desktop):** "Summary failed" notifies like other attention states,
  once per attempt (keyed on the attempt's `startedAt`, so a re-failed retry notifies again).
  "Summary ready" notifies like a completed run, from the shell's `forkCompactionCompletedAt`,
  which the orchestrator sets only on completion, not on "Continue with full history". Both follow
  the usual sound, in-app toast, archived and hidden-thread rules, and open the fork on click.
- **Not done:** no unread dot on completion. Unread derives from the latest run's completion,
  and a compacting fork has no run yet. The source thread shows nothing.

**Known gaps in the built feature:**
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

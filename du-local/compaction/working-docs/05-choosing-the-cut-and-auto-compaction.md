# 05 · Choosing the cut point, and automatic compaction (parked proposal)

Status: **parked.** These are ideas and open questions, not an agreed design. Nothing here is built.
It builds on the manual "Fork and compact up to here" feature ([02](./02-fork-and-compact-design.md)),
which is built on `du-local`.

## Why this matters

Compacting up to a point works well when the user chooses the point sensibly, and badly when
Claude compacts the whole conversation at an arbitrary moment. A well-chosen point gives:
- **a tail** that carries the momentum: recent decisions and the work in progress, kept verbatim;
- **a head** that is mostly background (exploration, planning, back-and-forth), and can be
  blurred into a summary without hurting the current work.

This matches how a person remembers a task: the current effort is sharp, and what came before is
only remembered roughly.

## How the user chooses today (the heuristic to reproduce)

In the user's own words, paraphrased:

1. Sense the trail of the current focus: what you still remember and are working on.
2. Scroll back until you reach the point where you no longer remember how that effort started.
3. Find the meaningful moment that started the current effort: usually the **"go" prompt** that
   approved a plan, for example "go implement it". Planning and back-and-forth come before it;
   execution comes after it.
4. Cut there, so the tail starts with the "go" for that effort, and everything before it becomes
   the summary.

In other words: **the cut belongs at the moment of commitment**, where deliberation turned into a
decision. Only the conclusion of the deliberation matters later; the execution after it is what
needs to stay sharp.

**Decided: cutting exactly at the "go" prompt is the baseline.**
- An alternative was considered: start the kept part one message earlier, at the assistant's plan
  that "go" approved, so the plan stays verbatim.
- The user's view: not needed for now. Execution after "go" stays sharp, and in their workflow the
  plan usually exists in written design docs anyway, which the agent can re-read. Keep it simple.

## Proposal A: let a model find the "go" points

Keyword matching on short approval messages ("go", "yes", "do it") is too weak. Whether a message
is a real commitment depends on context. The user's direction instead:

- **Run the detection in a separate forked thread or side query,** so it never touches the working
  thread. Ask the model to list the **"go" points** in the conversation. For each one, return:
  - the **literal user message**;
  - a **3-point summary** of the effort it started (what was decided, what work followed, whether
    it's still in progress);
  - its position (message ID or index) and the size of the tail if cut there.
- **Choose the cut by a size rule:** "take whatever gives a tail of 100k+ tokens". That is,
  walking back from the end of the conversation, use the first "go" point whose tail exceeds about
  100k tokens.
- Check the chosen point with the fail-closed resolver from 02, like any user click. If it's
  refused, try the next candidate, or stop.

### Open questions for A

- **The exact size rule.** Is "the first go point, from the end, whose tail exceeds 100k" right?
  Or "the latest go point whose tail stays under a cap", so the tail doesn't eat the window? 100k
  is a starting guess; it probably should depend on the model's window size.
- **The detection input.** Running the detection model over the full transcript is expensive,
  since that's the very context we're trying to shrink. Options:
  - an outline: the user's prompts verbatim, one line per assistant turn, tool names only, and
    token positions;
  - a cheap model (Haiku) over that outline;
  - resuming the session itself at a warm cache, which is cheap only while the cache is alive.
- **Output format.** Structured JSON (candidates, reasons, confidence) so the choice can be logged
  and shown to the user.
- **When nothing looks like a "go"** (an open-ended exploration thread), don't compact.

## Other ideas raised (not chosen, kept for later)

- **Signals instead of a model.** Plan mode switched off; the first file edit after a long
  read-only stretch; commits; delegated tasks launched; long time gaps between turns. These are
  cheap and could shortlist candidates for the model.
- **Scoring by "reach-back".** For each candidate cut, measure how much the tail depends on things
  that appear only in the head: identifiers, files, decisions. The bench in
  [03](./03-evaluating-summaries.md) already computes "details only before the cut" and "details
  used after the cut". A good cut has a large head and little reach-back.
- **Milestone send.** The user knows the commitment moment when they type "go". A send option or
  keybinding could mark that message as a preferred cut point, recording the decision as it
  happens. It's the same kind of per-message intent as the WIP send that already exists on this
  branch.
- **Learn from past manual cuts.** Every "Summarize up to here" the user did in the Claude TUI left
  a record in `~/.claude/projects/*/*.jsonl`:
  - a `system` / `compact_boundary` entry whose `compactMetadata.preservedMessages.uuids` lists the
    kept messages (the first is where the user cut);
  - a summary entry with `summarizeMetadata.direction: "up_to"`.

  Mining these (read-only) gives real examples of where the user chose to cut. Any heuristic, or
  Proposal A, can then be scored on "would it have picked the same point?". It's free, needs no
  model calls, and is probably the best first step when this is picked up again.

## Proposal B: automatic compaction

Goal: leave a thread running. When its context crosses a threshold, T3 chooses the cut (Proposal
A), compacts, and the work continues on its own.

### Sketch

- **Trigger:** a per-thread opt-in, with a threshold below Claude's own auto-compaction. Claude's
  threshold is set by "Auto-compact after" in the Claude provider settings (see
  `docs/user/providers-claude.md`); raise it so T3 acts first.
- **When:** only at a clean turn boundary (between turns, thread idle). Then the cut rules hold,
  and the prompt cache is still warm, so the summary call is cheap. T3's
  `apps/server/src/orchestration-v2/IdleCompaction.ts` already times work against
  `promptCacheExpiresAt`.
- **In place, not a fork:** "the work just continues" means the thread's own session is swapped
  for the compacted one. This is the in-place variant that 02 deferred: the same pipeline, plus
  switching the thread's active provider thread to the new session. Keep the old session on disk
  so **Undo** is real.
- **Visible:** a marker such as "Auto-compacted before 'go implement fork-and-compact' · 812k →
  240k · chosen because: approval of the current plan", with **Show summary** and **Undo**.
- **Fail-closed:** no confident candidate, or the resolver refuses, means do nothing. Claude's own
  auto-compaction remains the fallback, so it's never worse than today.

### The blocking problem: long self-driving turns

The user's agents often run **very long single turns**, working autonomously for a long time with
no user message and no turn boundary. Then:
- there is no moment between turns to compact, so Claude's own mid-turn auto-compaction fires
  first;
- there are no fresh "go" points inside the turn, since the last user message may be far back.

So Proposal B as sketched only works for threads with frequent turn boundaries. Delegate-heavy
threads qualify, because each delegate notice starts a new turn. **Open question: how to handle
long turns.** Ideas, none evaluated:
- **Interrupt at a safe point:** between tool calls, with no tool call pending. Then compact and
  resume with an automatic "continue" message. Risky: it interrupts work in progress, and needs a
  reliable "safe point" signal from the adapter.
- **Cut inside the turn:** the kept tail starts in the middle of the current turn. This breaks
  02's "clean turn boundary" rule, and needs a careful look at Claude's `resumeSessionAt` rules
  for entries inside a turn.
- **Steer Claude's own compaction instead:** influence what Claude's mid-turn auto-compaction
  keeps (instructions, settings) rather than replacing it. Unknown what the SDK allows.
- **Accept it:** auto mode only for threads with turn boundaries; long turns fall back to Claude.

## Suggested order when picking this up

1. Mine past manual TUI cuts (read-only) into a small labelled set.
2. Prototype Proposal A offline against that set: detection prompt, size rule, scoring by match
   with the user's choice. Optionally score the result with the bench (03).
3. Decide the long-turn question for B.
4. Build in-place compaction (02's deferred variant), then the automatic trigger.

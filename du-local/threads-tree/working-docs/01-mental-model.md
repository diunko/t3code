# 01 · Threads tree: the mental model

**The sidebar is an outline, like Workflowy.** Every thread is a bullet under the thread it came from.
[02](./02-end-state.md) is the exact behaviour, [03](./03-plan.md) what to build. The earlier model
(families, leads, nesting) is in [`_archived/`](./_archived/).

## Eight rules

1. **Every thread is a bullet under the thread it came from:** forks, delegates, subagents, side chats.
2. **Nothing moves unless you move it.** Activity only orders siblings. Forking never moves anything.
3. **Outdent (←)** moves a bullet one level left, right after its parent, with everything under it.
   **Indent (→)** moves it back one level, at most to where it came from.
4. **Promote (↑)** swaps a bullet with its parent: it takes the parent's place, and the parent becomes
   its first child. Repeat to climb.
5. **If a parent isn't in this section, its ghost holds the place.** In the active tree, Working and
   Settled alike.
6. **Settle or snooze applies to the whole branch.** Undoing it brings the branch back. Settling the
   top settles the tree.
7. **Running or needing you always shows,** under its ghosts, even in a settled branch. So does a
   result that arrived after you settled.
8. **Indentation is honest.** No cap.

```
* Main thread
  * sub-experiment          ⑂
    * its sub-experiment    ⑂
* follow-up                 ⑂    ← outdented
```

## What the positions mean

- **A fork is a sideline.** The main thread is where context accumulates; you fork to try something and
  bring the result back. So a fork starts inside its parent, compacted or not.
- **Outdented is follow-up work:** a peer of its parent. At the left edge it's a main thread of its own.
- **Promoted is taking over:** this is the main thread now, and the old one hangs under it. Outdent makes
  a peer; Promote makes a head.
- **To keep a child when putting its parent away,** outdent the child first, then settle the parent.
- **To put a whole effort away,** settle its top.

## Facts and intent

- **Facts:** where a thread came from (lineage). Never changed by the tree.
- **Intent:** where you moved a bullet, and whether a settle or snooze took the branch. Stored on the
  server, set only by the user.
- **Nothing is guessed.** No leader, no "main thread" detection, no recency rule for position.

## Two guardrails

- **Only your own Settle or Snooze in the tree takes the branch.** Auto-settle puts away that one thread
  and leaves a ghost; otherwise an idle main thread would hide forks in use.
- **Past settles don't take branches.** Their parents show as ghosts.

## Given up, on purpose

Leads and families, Make lead, Nest and Unnest, the indentation cap, and forks staying behind when their parent is settled.

## Out of scope: the time chamber

An idea for later: explore in the main thread, write the exploration up as a document, rewind to where it
started, and go on with the document as context.

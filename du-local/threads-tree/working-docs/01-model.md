# 01 · Threads tree: the model

A sidebar mode that keeps related threads together as a **family**: the thread you started with, its
forks, subagents and side chats. It's today's attention list, grouped **project → family → thread**,
not the Boring sidebar: the Working section stays, at the bottom. [02](./02-display.md) is the look,
[03](./03-decisions-and-plan.md) the decisions and the plan.

## Facts and intent

**Facts exist already** on every thread: `lineage.rootThreadId` (the family), `parentThreadId`,
`relationshipToParent` (`fork` or `subagent`), `sideChat`, and `forkedFrom` (the run it branched at).

**Intent is new, and set only by the user.** Two optional thread fields, stored on the server:
- **lead:** this member is the family's top line. By default it's the root.
- **nested:** this fork is a sub-exploration of its parent.

Nothing moves by itself. A compacted fork is an ordinary fork until the user promotes it.

## Placement

| Thread | Place | User can change it |
|---|---|---|
| Lead (default: root) | The family's left edge | **Make lead** on any listed member |
| Fork, compacted or not | One step under the lead, however deep its history | **Nest under parent** / **Unnest** |
| Nested fork | One step under its own parent | |
| Subagent, side chat | One step under its own parent | No |

After **Make lead**, the former lead becomes an ordinary member, one step under the new one.

## Sections

Sections are decided per thread (pinned, active, working, snoozed, settled), as today.
- **Split:** a working fork moves to Working and returns to its family when done. So part of a family
  can be in each section.
- **Subagents, side chats and nested forks stay with their parent**, in its section, even while working.
- **Pinned:** only that thread, at the top, outside its family. Its subagents and side chats aren't
  shown while it's pinned.
- **Working** stays at the bottom, with the same project and family grouping.
- **Settle and snooze** are per thread. Side chats can be settled too; a settled one is listed in the
  Settled shelf, so it can be brought back. Subagents can't be settled.
- **A missing parent** (settled, snoozed, in another section): members attach to the nearest ancestor
  shown in the same section. If there's none, the most recently active member is shown as lead. The
  stored `lead` isn't changed.

## Ordering

- **Urgency:** needs the user (question, approval, guest request), failed, fresh result, woke, working,
  then waiting and idle.
- **Projects** by their most urgent thread, then recency. "No project" comes last.
- **Families** within a project by their most urgent member, then recency.
- **Within a family:** lead first, then tree order, siblings by most recent activity.
- No collapsing: the user manages the list by settling.

## Not in scope

Mobile, moving a thread to another family, drag and drop (off in this mode).

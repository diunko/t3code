# 01 · Threads tree: the model

A sidebar mode that keeps related threads together as a **family**: the thread you started with, its
forks, subagents and side chats. It's today's attention list, grouped **project → family → thread**,
not the Boring sidebar: the Working section stays, at the bottom. [02](./02-display.md) is the look,
[03](./03-decisions-and-plan.md) the decisions and the plan.

## Facts and intent

**Facts exist already** on every thread: `lineage.rootThreadId` (the family), `parentThreadId`,
`relationshipToParent` (`fork` or `subagent`), `sideChat`, and `forkedFrom` (the run it branched at).

**Intent is set only by the user.** Two optional thread fields, stored on the server:
- **lead** (`leadAt`): when the user made this member the family's top line. The latest in the family
  leads; with none, the root does.
- **nested** (`nested`): this fork is a sub-exploration of its parent.

Nothing moves by itself. A compacted fork is an ordinary fork until the user promotes it.

## Placement

| Thread | Place | User can change it |
|---|---|---|
| Lead (default: root) | The family's left edge | **Make lead** on the root or a fork |
| Fork, compacted or not | One step under the lead, however deep its history | **Nest under parent** / **Unnest** |
| Nested fork | One step under its own parent | |
| Subagent, side chat | One step under its own parent | No |

After **Make lead**, the former lead becomes an ordinary member, one step under the new one.

## Sections

Active, Working and Settled show the same tree: project, family, member. Sections are per thread.

| Thread | Where it shows |
|---|---|
| Listed thread (root or fork) | Its section as today. A working fork moves to Working and returns when done |
| Delegate, finished | Active tree under its parent, until settled by the user or by auto-settle |
| Native subagent, finished | Settled, under its parent |
| Any agent (delegate or native), working | Working, under its parent |
| Any agent that needs the user | Active tree, under its parent |
| Side chat | With its parent; settling it moves it to Settled |
| Agents and side chats of a settled parent | Settled with it, and back if it's un-settled. **A display rule: nothing is written** |
| Forks of a settled parent | Stay where they are |
| An agent the user un-settled ("Keep open") | Active tree, even under a settled parent |
| Nested fork | Its parent's section, see "Lead and nested" |
| Archived | Hidden |

A running or needs-you agent of a settled parent still shows in Working or the active tree.

- **An agent's finished result is never "fresh"**: it goes to its parent. Its star stays grey and it
  doesn't raise its family. A question, approval or failure still does.
- **Delegate or native** is `creationSource` (`mcp` or `provider`).
- **Context parents:** when a member's parent is in another section, the parent appears as a dim line
  without a mark. Clicking it opens the thread. It doesn't count in the section's number and has no
  actions. Forks attach to the family's shown lead instead; they don't pull in a context parent.
- **Settle and Keep open** use the usual hover buttons on every row, agents included, except an agent
  that is working. No bulk actions.
- **Pinned:** only that thread, at the top, outside its family. Its agents and side chats show in the
  tree under it as a context parent.
- **Settled** stays collapsed by default. Under each parent, the newest few agents show and "N more"
  loads the rest on click; the browser never receives hundreds up front.

## Lead and nested

- **Lead:** the family's latest choice, among the threads this client lists (not archived, deleted or
  hidden). While it is settled, snoozed, pinned or in another section, the root stands in; without the
  root, the most recent thread. An earlier choice doesn't come back. A lead shown as a context parent
  still leads that section, as a root does.
- **A nested fork that becomes lead** leads, and its flag waits: it's nested again when another thread
  is made lead. A lead offers neither Nest nor Unnest.
- **A nested fork's section,** first rule that matches:

| When | Where |
|---|---|
| Itself pinned, snoozed or settled | There, as any thread. Settled shows its parent as context |
| It asks, failed, woke, or has a fresh result | Active tree, under its parent |
| Its parent is settled, and it works | Its own section, under its parent: Working, or the active tree |
| Its parent is settled, and the user kept it open | Active tree, under its parent |
| Its parent is settled | Settled, with it. A display rule: nothing is written, and it isn't counted |
| Its parent is snoozed, or a finished agent | Its own section, under its parent as context |
| Otherwise | Its parent's section, working or not |

- Its agents and side chats go with it, as with any parent.
- **Its parent is missing** (deleted, archived, hidden, not loaded) or its lineage loops: an ordinary
  fork, under the lead.
- A nested fork always has a row: in Settled, also under a parent its shelf doesn't show yet (as
  context), and never behind "N more", nor the agent it is nested under.

## Ordering

- **Urgency:** needs the user (question, approval, guest request), failed, fresh result, woke, working,
  then waiting and idle.
- **Projects** by their most urgent thread, then recency. "No project" comes last.
- **Families** within a project by their most urgent member, then recency.
- **Within a family:** lead first, then tree order, siblings by most recent activity.
- No collapsing: the user manages the list by settling.

## Not in scope

Mobile, moving a thread to another family, drag and drop (off in this mode).

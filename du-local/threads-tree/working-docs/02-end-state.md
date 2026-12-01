# 02 · Threads tree: the end state

What the feature is when done. A Labs toggle (**Settings → Labs → Threads tree**), web and desktop, per
device, off by default, exclusive with the Boring sidebar. With it off, nothing changes.

## Layout

Top to bottom: pinned rows, the active tree, Working, Snoozed, Settled. Active, Working and Settled show
**project → outline**.

- **Projects** are ordered by their most urgent thread, then recency. "No project" comes last.
- **Siblings** are ordered by their branch's most urgent thread, then recency. An outdented bullet
  comes right after the bullet it was outdented from; several keep sibling order among themselves, and
  an urgent one raises the bullet it came from along with it.
- **No collapsing,** except the Working, Snoozed and Settled shelves and "N more" in Settled.

## Position

- **Tree parent:** the thread's lineage parent, unless the user moved it. A moved thread stores a thread
  of its lineage tree, or "top level". A promoted-over thread sits under the one that took its place.
- **No loops:** a move that would make one is refused. Threads that are archived or not known can still
  leave one; every walk is guarded against it. The loop opens at its oldest moved thread, at the top level.
- **Outdent** sets it to the current tree parent's own tree parent, or top level. **Indent** moves it one
  level back along its real parent's own path, at most to that parent; straight there when the parent
  has moved elsewhere since. It skips levels on that path that aren't in the thread's lineage.
- **The branch moves along,** since children hang off the bullet.
- **If the tree parent is deleted, archived or not known,** the nearest existing lineage ancestor of it is
  used, otherwise top level. Past one this side doesn't hold, that is the lineage's root. A tree parent
  that isn't a lineage ancestor: the thread's place by lineage. The stored choice isn't changed.
- **A move holds off auto-settle** for the thread and what hangs under it, like activity, and doesn't hide
  a thread: see [Sections](#sections).
- **Offered on forks,** and Outdent on a promoted-over root. Not on subagents, delegates or side chats.

### Promote

T is the promoted bullet, P its tree parent, G P's tree parent or the top level.

**Exactly two links change: T hangs under G, and P hangs under T.** Every other thread keeps its tree
parent.

```
before            after promoting T
G                 G
  * P               * T
    * T               * P      ← first
      * t1              * p1
    * p1              * t1
  * g1              * g1
```

- **T's children stay with T; P's other children stay with P.** G's other children are untouched.
- **Promoted-over threads come first** among T's children, the latest first, for good. The others follow
  in the usual order, also when one of them needs the user. No stored order: such a thread comes before
  T in the lineage, or has no lineage with T and wasn't outdented. "Latest" is the oldest one, which
  holds while a thread climbs its own line. What was outdented from them comes right after.
- **Threads outdented from P** stay at their level, right after T.
- **Undo is promoting P:** it gives back exactly the tree before.
- **Again and again** climbs one level each time. At the top level there's nothing to promote over.
- **Who:** a fork or a promoted-over root, over a root or a fork, shown as a row or a ghost. Not agents
  or side chats, nor over them. Not while T is settled, snoozed or archived: what hangs under T would go
  along with it.
- **Settle and snooze follow the new tree.** If P had taken T along, T and its children come back, and P
  stays away.
- **Outdent** on P moves it out beside T. **Indent** is offered only where it makes no loop, and not
  where the real parent is above the thread already.
- **A settled P** can't be promoted back; un-settle it first.
- **If T is archived or deleted,** what hung under it returns to its place by lineage.
- **New forks** hang under the thread they were forked from, wherever it is.
- **Two devices:** the command names the parent it swaps with; if that's no longer T's parent, it's refused.
- **Nothing else changes:** lineage, recency, unread state, notifications, running work.

## Sections

| Thread | Section |
|---|---|
| Root or fork | As today: pinned, active, Working, Snoozed or Settled |
| Delegate, finished | Active, until settled by the user or auto-settle |
| Native subagent, finished | Settled |
| Any agent, working | Working (active when the Working section is off) |
| Any agent that asks or failed | Active |
| Side chat | Active, or Working while it works |
| Anything a settled branch took | Settled, once the shelf shows the branch's top |
| Anything a snoozed branch took | Hidden until the branch wakes, then back |
| Archived | Hidden. Its finished agents and side chats too, when no ancestor of theirs is left |

- **A branch takes what is older than its settle or snooze.** A thread stays out while it is working or
  asks, and once something happened to it after: a result, a failure, an un-settle ("Keep open"), a move,
  a wake, its creation. That must be newer than every branch above it; the nearest one that takes it decides. An
  agent's result doesn't count: it goes to its parent. Where a time is missing, the thread stays out.
- **An un-settle or a move after that keeps the thread's own branch out too.** A move that leaves a thread
  in a branch that had taken it doesn't count.
- **Its own pin, snooze or settle wins.**
- **Until an ancestor is known** (the first moment after connecting, or a failed read) its branch isn't
  either, so the thread shows in its own section.

## Ghosts

- A ghost is a dim line without a mark, icon, age or actions. Clicking it opens the thread. It isn't
  counted and isn't a jump target.
- Every shown thread's tree ancestors are shown: as rows where they belong to the section, otherwise as
  ghosts, up to the top level.
- **Pinned** threads show at the top, and as ghosts in the tree when something hangs under them.
- **The same thread can be a row in one section and a ghost in another.**

## Settle and snooze

- **In the tree, Settle and Snooze store that they took the branch,** children or not: from a row, a menu,
  the header, the palette or a shortcut. One yes/no field each. Nothing is written to the children.
- **Un-settle and un-snooze bring back what it took.** Auto-settle leaves that alone meanwhile, and counts
  its return as activity. Threads settled on their own stay settled.
- **Auto-settle, earlier settles, and settles from elsewhere** (default sidebar, mobile, agents) don't set
  it, so children stay under the ghost. Settling a settled branch again from there leaves it as it is.
- **Agents follow the same rule as forks:** only a branch settle takes them along.
- **A snooze takes the branch only while the thread has a row in Snoozed** to wake it from. Agents don't.
- A branch settle leaves running members running; the existing guard still refuses to settle a thread
  that is itself running.
- **The count on Settled** stays as today: threads and side chats settled themselves.

## Rows and marks

As built and approved; the mocks are in [`../mocks/`](../mocks/).

- **Row:** status mark, title, kind icon, age. Monospace 12px on 20px lines, about 15px per level, all
  four in one place in `index.css`. Bold only on the open thread, with a tint and an accent edge.
- **Titles:** strong when a thread needs the user or has news, softer otherwise. Project names dim.
- **Hover:** snooze and settle over the age. **Right-click and header menu:** `← Outdent`, `→ Indent`,
  and `↑ Promote`, each with its arrow as the icon, where they apply.

| Mark | State | Dark | Light |
|---|---|---|---|
| `?` | Question, guest request | `#c792ff` | `#9333ea` |
| `?` | Approval | `#ffb347` | `#d97706` |
| `∗` | Unread result | `#4ade80` | `#16a34a` |
| `∗` | Idle and read: the calm default | muted | muted |
| `●` | Working, preparing, summarizing, goal | `#5aa9ff` | `#2563eb` |
| `○` | Waiting | muted | muted |
| `!` | Failed, summary failed, usage limit | `#ff6b6b` | `#dc2626` |
| `↺` | Woke | `#2dd4cf` | `#0891b2` |

- **An agent's finished result is never "unread":** it goes to its parent.
- **Mark colours are one light and one dark set,** the same in every theme. Every mark has a tooltip and
  an accessible label.

## Data

- **Agents, and settled ancestors the shell leaves out,** come from `orchestration.getAgentThreads`, only
  while the tree is on; settled agents only while Settled is open. The normal thread feed, other sidebars, mobile, notifications and counts are unaffected.
- **Moving, or settling a branch, never changes** recency, unread state, lineage or any child.
- **Agents can read** lineage root, fork point, tree parent and side chats; they can't move bullets.

## Not included

Mobile, dragging, manual sibling order, moving a thread outside its own lineage, bulk actions.

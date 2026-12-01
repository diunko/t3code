# 01 · Threads tree: the model

A sidebar mode where related threads stay together as a **family**: the thread you started with,
its forks, its subagents and side chats. Today each appears as its own unrelated row. The list stays
**attention-first** as it is today: what needs you comes first. This document defines what belongs
where. [02](./02-display.md) covers how it looks, and [03](./03-open-questions-and-plan.md) the open
questions and the plan.

## Facts and intent

**Facts already exist** on every thread, the same on every device and readable by agents:

| Field | Meaning |
|---|---|
| `lineage.rootThreadId` | The family: every thread with the same root is in it |
| `lineage.parentThreadId` | The direct parent; forks of forks form a real tree |
| `lineage.relationshipToParent` | `fork` or `subagent` |
| `lineage.sideChat` | A side chat (a fork shown only inside its parent) |
| `forkedFrom` | The exact run, and so the message, a fork branched at |

**Intent is new, small, and set only by the user.** Two optional thread fields, stored on the server
so they sync across devices and survive reloads:
- **`lead`**: this member is the family's top line. By default it's the root.
- **`nested`**: this fork is a sub-exploration of its parent, not an alternative path.

Agents need no new concepts: ids stay the source of truth. When it matters, an agent can read the
intent, for example "this fork is a sub-exploration of X".

## Placement

| How the thread was made | Default placement | User can change it |
|---|---|---|
| Subagent or delegate | **Nested** under its parent | No |
| Side chat | **Nested** under its parent (shown inside its parent, as today) | No |
| Fork, including fork and compact | **Branch**: beside its parent, at the parent's level, marked ⑂ with "from message N" | **Nest under parent** / **Unnest** |
| Any member | | **Make lead**: takes the family's top line; the former lead takes its normal place |

- **Nothing moves by itself.** A compacted fork stays a branch until the user promotes it.
- **Forks of forks** follow the same rules recursively, from their own parent.
- **Depth is capped** for display (02). The model itself is a real tree.

## Ordering: attention-first, families together

- The list keeps today's order, driven by what needs the user, then recency. The change is that
  **a family moves as one unit**.
- **A family sorts by its most urgent member.** If any member needs input or approval, or has
  failed, the whole family rises, and that member is marked inside it.
- **Within a family:** the lead first, then members in tree order, siblings by most recent activity.
- The project grouping of the Labs "Boring sidebar" mode is not used here. That mode puts every
  active thread on top, which is the opposite of attention-first.

## Settle and archive

They stay per thread.
- **A settled or archived member leaves the family view** and goes to Settled or Archived as
  today. The family shows only active members.
- **If the lead settles while other members are active,** the most recently active member is shown
  as lead. The stored `lead` field isn't changed, so un-settling restores it.
- **A family whose members are all settled** shows in Settled as one family.

## Not in scope

- Mobile.
- Reparenting (moving a thread to another family). Provenance is a fact; only the presentation
  intent is editable.
- Drag and drop between families.

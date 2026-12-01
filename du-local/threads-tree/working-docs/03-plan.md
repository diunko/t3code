# 03 · Threads tree: plan

## Where it stands (2026-12-01)

| Built | Commits | Fate |
|---|---|---|
| Display: rows, marks, project grouping, toggle | `97871cd88c` to `25b8b30dcd` | Keep |
| Agents, Settled as a mirror, ghosts for agents | `8090edf722`, `6d31ec9504`, `217c55d541` | Keep, simplify the rules |
| Lead and nest | `1f75e48255`, `53fa751bd1` (not pushed) | Replaced by the outline |
| The outline (A) | `e1ce4d35ff`, `411c703c63`, `5ddd0e4c06` (not pushed) | Built; the first two reviewed |
| Promote (A2) | `feat: promote a thread over its parent in the threads tree` (not pushed) | Built; not reviewed |

**Seen working:** a render of the sidebar with made-up threads, dark and light, moved and settled through
its right-click menu. The dev data, read from a copy: the old lead and nest rows and events load, and
all active forks with settled ancestors show under them.

**Promote seen working:** the real app on an in-process environment: three promotes over a settled ghost
root and back, dark and light, through the right-click menu.

**Seen on the real dev server:** the outline with ghosts over old settled parents; Outdent, Indent, and
settling and un-settling a whole branch, on the Harbor Lights test threads.

**Left from lead and nest:** nothing but the `thread.tree-updated` event, which moves now use. Stored
`leadAt` and `nested` are unknown fields and dropped when read.

## A. The outline

1. **Replace `leadAt` and `nested`** with the moved position (tree parent) and the branch fields for
   settle and snooze. `leadAt` and `nested` were never released: remove them, their commands and event, and
   make sure stored dev data and events that carry them still load.
2. **Server:** outdent and indent as one "set tree parent" command, validated against the thread's lineage;
   settle and snooze take an optional "with branch"; un-settle and un-snooze end them, auto-settle leaves
   them unset. Keep the capability check, with a new capability name.
3. **Tree building:** one outline per project from tree parents; ghosts for every missing ancestor; the
   section table and rule 7; honest depth. Remove families, `pickLead`, forks-under-lead, nested rules and
   the cap. Expect `Sidebar.tree.ts` to shrink.
4. **Menus:** Outdent and Indent replace Make lead, Nest and Unnest.
5. **Agent reads:** they treat any settled parent as taking its agents along today; follow the branch
   field instead, on server and client.
6. **Tests:** a property table (own state × ancestor states × position × branch settled or not): every
   thread that should show has exactly one row, ghosts chain to the top level, nothing moves on activity.
7. **User docs:** `docs/user/thread-sidebar.md`.

Then an independent review, and a look on the real dev threads.

## A2. Promote

1. One server command that writes both positions in one event batch, names the expected parent, and refuses
   loops. Positions can now point at a descendant in the lineage, so every walk and every validation must
   hold without "ancestors only".
2. Promoted-over threads first among their siblings, derived from lineage.
3. `↑ Promote` in the right-click and header menus. Indent hidden where it would loop.
4. Agent reads and auto-settle follow the new positions; ghosts over a promoted chain are known.
5. Property table over random trees and random sequences of promote, outdent and indent: no loop, one row
   per thread, promote then promoting the old parent restores the tree.
6. Review, together with `5ddd0e4c06`.

## B. What agents read

Root, fork point, tree parent, side chats. Changes agent-visible text, so run the evals AGENTS.md names;
tell the user the rough cost first.

## C. Polish, by the user's taste

- 12 or 13px.
- Only the newest few delegates per parent in the active tree, with "N more".
- Unconfirmed builder choices: the side-chat bubble icon, plain project names, no branch, PR or provider
  badges on rows, Settled rows showing the settle time.
- A theme file from nap's colours.

## Not tried yet

A branch with something running or asking, snoozing a branch, un-settling one thread inside a settled
branch, a running agent in Working, multi-select, keyboard jumps, two devices, the desktop app. `5ddd0e4c06`
(what stays out of a branch, auto-settle inside one) has tests but no independent review.

**When merging into a running dev server:** a new `packages/shared` export breaks the web app until Vite
restarts; touching `apps/web/vite.config.ts` restarts it.

## Known gaps

- A thread promoted or outdented out of a settled branch can auto-settle right away when it is idle for long.
- The latest promoted-over thread isn't always first when the threads passed aren't in one line. Their
  order can't be told from the links alone.
- Outdented onto a level that has no lineage with it, a thread can pass for a promoted-over one when what
  it came from is elsewhere.
- A server with the outline but without Promote still offers it; the command fails and the rows go back.
- Archiving the top of a settled branch lets its forks go: they return to the active tree.
- A fork between a thread and its root that is archived doesn't hold its level: the thread goes to the
  root's level, not to the next ancestor's, unless this client still holds the archived one.

- After a reload while the newest thread is archived, unarchiving it doesn't refetch its agents until
  another settlement change or a reconnect.
- Snoozing a branch-snoozed thread again from elsewhere brings the branch back. Keeping it would also
  move its time, and take threads that had stayed out.
- A thread a branch held can auto-settle right after the branch returns when its pull request merged or
  closed, as after a snooze of its own.
- Auto-settle doesn't see a branch across linked environments, or past an archived ancestor.
- Until a side chat's settled ancestors are read, or when that read fails, an idle one has no row.
- A failed agent read isn't retried until the next change or reconnect.
- "N more" can be off for parents with tasks delegated to a linked environment, or agents hidden by tags.
- At most 300 finished agents load at once.

## Facts worth keeping

- The sidebar list isn't virtualized: one pure memoized pass, and unchanged rows must not re-render.
- `thread.auto-settle` is a separate command from `thread.settle`, but ends in the same code.
- The branch fields count only while the thread is settled or snoozed. They are kept after, so auto-settle
  knows that a branch came back and when; the next settle or snooze overwrites them.
- Six active forks in the dev data have a settled ancestor; they must stay visible.
- Agent rows are "unlisted" (`threadFamilies.unlistedThreadsAtom`): point reads find them; lists, counts,
  pickers, notifications and caches don't.
- More in `_archived/03-decisions-and-plan.md`, "Facts found in the code".

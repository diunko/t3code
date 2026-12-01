# 03 · Threads tree: decisions and plan

## Status (2026-12-01)

| Step | State |
|---|---|
| 1. Display | Done (`97871cd88c`, look fixes to `25b8b30dcd`) |
| 2. Agents and Settled | Done and reviewed (`8090edf722`, `6d31ec9504`, `217c55d541`) |
| 3. Lead and nest | Done and reviewed (`1f75e48255`, `53fa751bd1`) |
| 4. What agents read, polish | Next |

**Seen working on the real dev data:** the tree in light, Iris and dark; 63 finished delegates; Settled
with context parents; "N more" loading.

**Also seen on the real dev server:** Make lead, putting the original back, Nest and Unnest, on the
Harbor Lights test threads (`updatedAt` unchanged); settling agents (63 settled by the user).

**Not tried yet:** un-settling an agent, a running agent in Working, a nested fork under a settled or
working parent, multi-select, keyboard jumps, two devices, the desktop app.

**Known gaps, from the step 2 review:**
- After a reload while the newest thread is archived, unarchiving it doesn't refetch its agents until
  another settlement change or a reconnect.
- A failed agent read isn't retried until the next change or reconnect.
- "N more" can be off for parents with tasks delegated to a linked environment, or agents hidden by
  tags. Clicking corrects it.
- At most 300 finished agents load at once.

## Decisions (2026-12-01)

1. **Marks:** tested in mocks; see 02. Approval and question share `?`.
2. **Projects are the top grouping.** No family in the dev data spans two projects.
3. **Pinned:** only the thread itself.
4. **Working section:** kept, at the bottom. In spirit this is the attention sidebar, not Boring.
5. **No collapsing.**
6. **Side chats are in the tree** and can be settled. The server's settle command has no side-chat
   restriction; they just had no row to settle from. Clicking opens them where they open today.
7. **Agents** read root, fork point, lead, nested and side chats; they don't set lead or nested.
8. **Forks indent one step under their lead.** Flush forks make two families in one project
   indistinguishable.
9. **Split:** a working fork moves to Working and returns when done (01 "Sections").

10. **Read and unread share the star:** grey and green.
11. **Agents (2026-12-01):** delegates stay in the tree until settled; native subagents go to Settled when
    finished; working ones go to Working. Settled mirrors Working, with dim context parents.
12. **Settling a parent takes its agents and side chats along** (display only). Forks stay.
13. **Choices made while building step 2, not yet confirmed (2026-12-01):**
    - A snoozed parent hides its finished agents and side chats; working and needs-you agents show.
    - A settled parent's side chat shows in the active tree while it asks, in Working while it works,
      and in the active tree once un-settled, like an agent.
    - "Settled parent" is a thread that is settled, or goes with one. A delegate under a finished
      native agent stays in the active tree, with that agent as context.
    - When a context parent is the family's root, the family's forks attach to it.
    - Working's number counts agents and side chats. Settled's is today's: threads and settled side
      chats, not agents.
    - A context parent in Settled brings its family in; the shelf's paging counts only settled threads.
    - "N more" stays open until Settled is collapsed.

14. **Choices made while building step 3, not yet confirmed (2026-12-01):**
    - The whole "Lead and nested" section of 01, above all: a failed or unread nested fork also leaves a
      Working or settled parent's section, and an idle one follows its parent into Working.
    - Make lead and Nest are rejected on archived threads, as Settle and Pin are, and allowed on settled,
      snoozed and pinned ones.
    - Nest under parent is also offered when the parent is the lead. The row stays in place; only its
      section rule changes.
    - A new fork starts without lead or nested.
    - From the review: a woken nested fork also leaves a settled parent's section, and one that goes
      along with a settled parent shows in Settled even when the shelf's page doesn't reach the parent.

## Facts found in the code

- **Why `leadAt` on each thread,** and not a lead id on the root: one write on the chosen thread, no
  root to be deleted, archived or not loaded, and the value arrives with the row that needs it. The
  server stamps it, so devices with wrong clocks agree; the later of two concurrent choices wins. It
  stamps after the family's others, so a server clock that went back can't lose a choice.
- **Lead and nest emit `thread.tree-updated`,** which keeps `updatedAt`. Older clients skip the event
  in a thread's stream and ignore the shell fields; an older server skips it when it replays to
  clients and drops the fields when it next writes the thread. Clients offer the actions only where the server advertises
  `threadTreeIntent`.
- **A task delegated to a linked environment** is a root in its own environment, so the server accepts
  Make lead on it; clients that show it under its parent don't offer it.

- **Settling doesn't cascade today.** Children settle by auto-settle; 7 delegates in the dev data are
  open under a settled parent.

- **The sidebar list isn't virtualized.** Rows are memoized with `content-visibility: auto`. Grouping
  must be one pure pass, and unchanged rows must not re-render.
- **Idle subagents aren't in the shell snapshot**, unless they have subagents of their own
  (`omitIdleSubagentShellsWith` in `ShellStream.ts`). The shell stream does send every later change of
  one, so a client holds what it saw change. The tree reads the rest with `getAgentThreads`: the open
  ones always, the settled ones while Settled is expanded.
- **Those rows are "unlisted"** (`threadFamilies.unlistedThreadsAtom`): point reads find them, so a row's
  actions work; no list, count, picker, notification or cache sees them.
- **A read goes stale** when a thread's settlement changes or an old thread comes back, since agents
  below it may open without a change of their own (`staleAgentThreadReads`).
- **`delegatedUnderParent` uses `threadKey`, not `scopedThreadKey`.** Step 1 mixed them up, so tasks
  delegated to a linked environment had no row.
- **Settle and un-settle have no lineage rule** on the server or in the client's commands. Settling
  detaches only that thread's own provider session binding.
- **Hidden threads:** `isSidebarHiddenThread` / `isListedThreadLineage` hide subagents and side chats,
  and `resolveSidebarRowThreadId` maps an open one to its listed ancestor. The tree needs its own rule.
- **Agents' thread list** returns parent and relationship, not root or fork point, and drops side chats.

- **Delegated tasks** (run by a linked environment) are hidden like subagents, under the thread they
  came from; the tree shows them there while they run, across environments.
- **A shelf or row callback that changes identity re-renders every row.** `onSnooze` did, in every
  mode; it's a stable callback now.

## Where it lives

- **Status:** `resolveSidebarThreadStatus` in `apps/web/src/components/Sidebar.logic.ts`.
- **Sections:** `partitionSidebarThreads` in `apps/web/src/components/Sidebar.tsx`.
- **Rows:** `apps/web/src/components/sidebar/SidebarThreadRow.tsx` (variants `card`, `slim`, `folder`).
- **Project folders and the Labs toggle:** follow the Boring sidebar (`boringSidebarEnabled`).

## Plan

1. **Display only, no new server data:** the Labs toggle, grouping, ordering, rows and marks. Then the
   user looks at it with real threads (colours, 12 or 13px, how a busy list feels).
2. **Agents and Settled:** the section rules in 01, context parents, the tree look in Settled, settle and
   Keep open on agents, and the server change that makes finished agents available.
3. **Intent:** `lead` and `nested` thread fields, on the server.
   - **Make lead**, on a fork or on the original, from the right-click and thread menus. The former lead
     moves one step under the new one. Agents stay with their own parent.
   - **Nest under parent** / **Unnest**, on forks, in the same menus. Not on hover.
   - Lineage never changes. A settled lead is replaced on screen and returns when un-settled.
4. **What agents read** (tool text changes need the evals AGENTS.md names; tell the user the rough cost
   first), and polish:
   - 12 or 13px. Stay at 12 unless the user wants to try 13.
   - Only the newest few delegates per parent, with "N more", if long lists get tiring.
   - Unconfirmed builder choices: the side-chat bubble icon, plain project names, no branch, PR or
     provider badges on rows, a pinned thread's members, and decision 13.
   - A theme file from nap's light-blue and dark colours, if the user still wants it.

Each step is one commit on `du-local`. Grouping and ordering are pure functions with tests.

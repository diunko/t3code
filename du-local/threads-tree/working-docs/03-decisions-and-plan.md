# 03 · Threads tree: decisions and plan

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

## Facts found in the code

- **The sidebar list isn't virtualized.** Rows are memoized with `content-visibility: auto`. Grouping
  must be one pure pass, and unchanged rows must not re-render.
- **Idle subagents aren't sent to clients**, unless they have subagents of their own
  (`omitIdleSubagentShellsWith` in `ShellStream.ts`). So there's no "done" mark.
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
2. **Intent:** `lead` and `nested` fields, with Make lead, Nest under parent and Unnest.
3. **Agents and polish:** what agents read (tool text changes need the evals AGENTS.md names), and
   whatever the user's look turns up.

Each step is one commit on `du-local`. Grouping and ordering are pure functions with tests.

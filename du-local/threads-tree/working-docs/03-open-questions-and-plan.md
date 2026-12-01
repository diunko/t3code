# 03 · Threads tree: open questions and plan

## Open questions

1. **Glyph set** (02 "Open choices"): approval vs input, `*` vs `-`, and how glyphs render with the
   UI font. Decide by looking at a real build with real threads, not in the abstract.
2. **Project display:** a badge only when the project changes from the row above, or always a small
   prefix? Attention-first ordering mixes projects, so this matters.
3. **Pinned threads:** does a pinned thread pin its whole family, or only itself (then shown
   detached at the top)?
4. **The Working section:** with families, is a separate Working section still useful, or is the
   `●` glyph in the main list enough?
5. **Collapsed by default?** Families with many subagents (a delegating thread can have 7+) may
   start collapsed, with a count. Threshold?
6. **Side chats:** they're shown only inside their parent today. Keep them out of the tree, or nest
   them like subagents?
7. **What agents can read:** confirm what `t3_thread_read` and the thread listing tools return for
   lineage, and add `lead`/`nested` there if agents should see the intent.
8. **Performance:** the sidebar list is virtualized and long. Grouping must be computed once per
   change (in the sidebar logic), and folding a family must not re-render the whole list.

## Where it lives in the code

- **Status:** `resolveSidebarThreadStatus` and `resolveThreadStatusPill` in
  `apps/web/src/components/Sidebar.logic.ts`. The glyph is a pure mapping from the existing status.
- **Rows:** `apps/web/src/components/sidebar/SidebarThreadRow.tsx` already has one-line variants
  (`slim`, `folder`). A new `tree` variant adds the leading glyph, the kind mark and indentation.
- **List:** the active-list building in `apps/web/src/components/Sidebar.tsx` and
  `Sidebar.logic.ts`. Families group by `lineage.rootThreadId`, and member order follows 01.
- **Lineage:** the thread shell already carries `lineage` and `forkedFrom`
  (`packages/client-runtime/src/state/models.ts`).
- **Intent fields:** `lead`/`nested` on the thread (contracts, orchestrator command to set them, shell
  projection), following an existing per-thread setting such as the settle override.
- **Labs toggle:** next to "Boring sidebar" in settings (`packages/contracts/src/settings.ts` and the
  Labs panel).

## Plan

1. **Display first, no new data.** Behind the Labs toggle:
   - group by root;
   - default placements only (forks branch, subagents nest);
   - attention-first family ordering;
   - one-line tree rows with the proposed glyphs.

   Look at it with the real dev data, then settle the glyph questions (Q1–Q2).
2. **Intent.** Add the `lead`/`nested` fields with their actions (Make lead, Nest under parent,
   Unnest), in the thread menu and the right-click menu.
3. **Polish:** folding and counts, pinned behaviour, the Working section decision, and what agents
   read (Q3–Q7).

Each step is one commit on `du-local`, with tests for the grouping and ordering logic (pure
functions), per AGENTS.md.

# 05 · Open questions and next steps

Update this as questions are answered. Move each result into 02 and its evidence into 03.

## Answered (2026-11-30)

- **Turn nodes:** display history only. They're kept as-is, as native summarizing does.
- **Context accounting:** recomputed every turn.
- **Cursor's summary format:** `[Previous conversation summary]: Summary:` + nine sections,
  `isSummary`, `messageCountAtLastCompaction = 3`.
- **Does T3 use the CLI's storage?** No. T3 uses `@cursor/sdk` and its local agent store. Same
  format, different place.
- **Can a compacted agent be built without private formats?** Yes, through the SDK's public store and
  checkpoint interfaces (03, SDK probe 3).
- **Sign-in from T3:** it already exists. Settings → Providers → Cursor uses `Cursor.auth.login`,
  with the key in T3's secret store.

## Open questions

### Format and SDK

1. ~~The default store kind~~ **Answered:** SQLite (`index.db` + per-agent `store.db`) (03, "T3's
   Cursor store").
2. ~~The same-process resume failure~~ **Answered:** `Agent.create` leaves a queued run, and the
   agent stays busy until something is sent (03, probe 4).
3. **`summary` and `summaryArchives`.** What do these nodes hold? Does anything (resume, a later
   native summarize, the SDK's conversation views) need them set on a compacted agent?
4. **Summarizing on a head agent. Answered (probe 4):** both strategies work. `prompt:claude-default`
   in agent mode gave a clean `<summary>` (5,011 characters) with no tool calls; `cursor-native`
   gave 3,153 characters. Compacted agents from both recalled all planted facts. `summarize()`
   takes no options in 1.2.0. Refusing executors don't block reliably, and no guard is used
   (decision: tool use during the summary call is acceptable).
4a. ~~Prompt cache for the summary call~~ **Answered (probe 5):** no. Cursor's cache doesn't carry
    across agents, even for an identical prefix. Each compaction costs one uncached read of the head
    (the summary call) and one of the summary plus kept part (the first turn); later turns cache
    normally.
5. **`blobEncryptionKey`** in `sdkMetadata`: what is it for (cloud sync?), and what should a new
   agent's be?
6. **Concurrency:** what does the SDK do if two processes (T3 and the library, or two T3 servers)
   open the same store? T3 must stop the source's live agent before reading, as the Claude design
   does. **Partly answered:** within T3's process the library's own connection is safe (WAL, 5 s
   busy timeout; 04 "In T3"), and the adapter closes the live agent first. Two T3 servers on one
   workspace are still untested.

### T3 integration

7. ~~Mapping T3 to Cursor prompts~~ **Answered:** by run id → start checkpoint, confirmed by
   `requestId` (01, "The cut point"). `<user_query>` carries T3's appended instructions, so no text
   matching is used.
8. **Resume through T3's adapter:** T3 opens agents with its own options (MCP servers, mode, sandbox,
   setting sources). Confirm a library-built agent resumes through `runner.open` with `agentId`.
   The wiring is tested with a fake runner; a real resume through T3 is still the manual check.
9. ~~How the fork's first send adopts the prepared agent~~ **Answered (built):**
   `attachPreparedFork` returns a provider thread on the new agent id (01, "How it plugs into T3").
13. ~~The head check on real data~~ **Gone (2026-12-01):** compaction no longer needs the source at
    its head; the base is the fork point's recorded snapshot (01, 04), so a source that moved on,
    including through a failed or cancelled run, doesn't block a compaction or its retry. Still
    open: whether a failed or cancelled fork-point run always records a usable
    `latestCheckpointRef` (if not, the fork is refused with `no-fork-point-checkpoint`).

### Behavior

10. ~~An Anthropic model~~ **Answered (canary, 2026-11-30):** with `claude-haiku-5-5`, compacted
    agents whose kept part holds 11 signed reasoning blocks resumed and recalled every fact, on
    JSONL and SQLite, for fixed, prompt and native summaries.
11. **Large size:** a kept part of about 100k tokens.
12. **The IDE:** open the Cursor IDE and its Agents window with a compacted agent present, fingerprint
    the files before and after, and check that nothing lists, changes or deletes it. Repeat after
    major updates.

## Follow-up ideas (not now)

- **Model switch:** resume a compacted agent with a different model family. Either Cursor handles
  foreign reasoning blocks itself, or the library drops `reasoning` parts from kept messages.
- **Text-replay fallback:** if the format check ever fails, a fresh agent whose first prompt is the
  summary plus a full XML-style record of the kept part (format in `_archived/05`).
- **The evaluation bench** applied to Cursor (`du-local/compaction/working-docs/03`).
- **Compacting CLI chats** (`~/.cursor/chats`): the same format, but outside T3's scope.
- **Pinned snapshot copy at fork creation:** copy the fork-point snapshot into the fork's own Cursor
  agent when the fork is created, so compaction and its retry survive deletion of the source agent.
  Costs duplicated storage, plus cleanup when the fork is deleted or continued with full history.

## Next steps

1. **Q1 and Q8:** one real Cursor turn through T3 on the dev server, then inspect the store kind and
   T3's records. Cheap; it needs the dev server and a Cursor thread.
2. **Q4:** both strategies on a head agent, with cache measurements.
2a. **Summary strategies in T3,** including the Claude backport:
    - add `packages/shared/src/compaction/` (`summaryStrategies.ts`, `prompts/claude-default.ts`,
      `DEFAULT_SUMMARY_STRATEGY_ID`);
    - move `CLAUDE_FORK_COMPACTION_PROMPT` there;
    - pass the resolved strategy to the Claude adapter's compaction method;
    - record the strategy id on the transfer's `compaction` state;
    - the Claude adapter declares `prompt` support.

    This is a small change and can land before the Cursor work.
3. **Q2 and Q3,** in the course of building the library.
4. ~~The library~~ **Done** (04), with fixtures and unit tests.
5. ~~The canary~~ **Done** (04), including Q10 (an Anthropic model).
6. **Q12, the IDE check,** by hand.
7. **Q11, the large-size check.**
8. ~~T3 integration~~ **Done** (01 "How it plugs into T3", 04 "In T3"), tested offline.
9. **Manual check on the dev server:** fork and compact a real Cursor thread, send in the fork, and
   confirm the new agent id in the thread details and that it recalls the summarized part (Q8, Q13).

Update 01–05 after each step.

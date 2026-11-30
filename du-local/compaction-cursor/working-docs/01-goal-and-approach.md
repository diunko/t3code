# 01 · Compacting Cursor threads: goal and approach

This is a living set of documents. It records what we know, what we've tested and what's open,
and is updated as research and implementation proceed.
- [02](./02-cursor-agent-storage.md): Cursor's on-disk chat format.
- [03](./03-experiments.md): the experiments behind each claim.
- [04](./04-library-and-canary.md): the planned library and end-to-end test.
- [05](./05-open-questions-and-next-steps.md): open questions and next steps.

The Claude version of this feature is designed and built; see `du-local/compaction/working-docs/`.
Read its 02 for the T3-side design (fork, background compaction, marker, fail-closed cut point),
which this work reuses unchanged.

## Goal

**"Fork and compact up to here"** for T3 threads that run on the **Cursor** provider: replace
everything before a chosen user message with a written summary, and keep that message and
everything after it exactly as it was, in a new fork. The source thread and its Cursor chat are
never modified.

## Constraints

- **Full fidelity after the cut.** Nothing in the kept part is shortened, summarized or turned into
  text. Tool calls and tool results stay as real messages. The only lossy part is the summary
  itself.
- **Anthropic models only, for now.** Threads use Claude models through Cursor. Resuming a compacted
  chat with a different model family is a later follow-up (05).
- **Fail-closed.** Every step that depends on Cursor's private format checks that the format is
  the one we know, and refuses otherwise. A refusal is acceptable; a wrong or corrupt chat isn't.
- **Only new chats are written.** Existing Cursor chats (CLI or IDE) are never edited.
- **Same vendor and billing.** The summary is written by the thread's own provider and model. Work
  code never goes to another provider.

## Why Cursor needs a different mechanism from Claude

| | Claude | Cursor |
|---|---|---|
| How T3 talks to it | Claude Agent SDK | `cursor-agent` through ACP (Agent Client Protocol) |
| Official way to seed a conversation | None, but the SDK can read, fork and resume session files, which are JSONL | **None.** ACP has `session/new`, `load`, `resume`, `fork`, `prompt` and so on, but nothing imports history. `load` and `resume` only reopen Cursor's own chats. |
| On-disk chat state | JSONL session file, one entry per line, `parentUuid` chain | SQLite `store.db`: content-addressed blobs (JSON messages plus binary nodes); see 02 |
| What T3 writes | A new session file: summary + copied entries with new IDs | A new chat store: summary blob + a new top node listing the **same** kept message blobs, with no copying or new IDs |

## Approach

### Primary: build a new Cursor chat store

Established by experiment (03): Cursor sends the model exactly the message list named in the
chat's top node, and blobs are addressed by `sha256(content)`. A compacted chat is therefore:

1. Read the source chat's top node: an ordered list of message blob IDs.
2. Cut the list at the chosen user message (fail-closed, see "Cut point" below).
3. Have the model summarize the part before the cut (below).
4. Write a **new** chat:
   - the source's system and context blobs;
   - one new user message blob holding the summary;
   - the **same blob IDs** for every kept message;
   - a new top node, turn nodes, context accounting, metadata and a transcript JSONL, all
     consistent with what Cursor writes itself (gaps listed in 04).
5. Verify the new chat by reading it back with the library and, in the canary, by resuming it with
   `cursor-agent`.
6. The fork's first send in T3 resumes that chat through ACP (`session/load` or
   `session/resume`) instead of starting from scratch.

### Fallback: text replay

If the store format changes or a check fails, the same result can be produced without touching
Cursor's files: a fresh Cursor session whose first prompt holds the summary and a full text record
of the kept part, in an XML-style format that keeps tool calls and results, then the user's
message. It's lower fidelity, since the model sees past tool use as text, but it relies on nothing
private. The format is sketched in 05. It's the fallback, not the plan.

### The summary call

A throwaway Cursor session (`session/new`) in **plan or ask mode** (read-only), with every
permission request refused. Its first prompt holds the part before the cut, rendered as text from
the source chat's own blobs, plus the summary instructions. The baseline instructions are the ones
Claude Code uses (`du-local/compaction/runs/…/scripts/strategy-claude-default.txt`). The session is
deleted afterwards. This keeps the cut exact and depends on the fewest Cursor features.

Alternative, not chosen: fork the source session with ACP `session/fork` and ask it to summarize
"everything before message X". It's cheaper thanks to the cache, but the boundary would be found
by the model rather than fixed by T3, and T3's Cursor adapter doesn't use `session/fork` yet.

### Cut point

Same rule as the Claude design: fail-closed, never fuzzy on its own. In Cursor's store, a user
prompt is a user message whose last text part is
`<timestamp>…</timestamp>\n<user_query>\n…\n</user_query>` (02). The cut is placed before the
message whose `user_query` matches the chosen T3 message, with structural checks first: a clean
turn boundary, every tool call answered by a result before the cut. How T3's records map to
Cursor's per-turn nodes is open (05).

## How it plugs into T3

The T3 side (fork, outbox effect, transfer state, marker, sends blocked while running, capability
flag `supportsPartialCompaction`) is the Claude design, implemented once. Cursor needs:
- an adapter implementation of the compaction method, built on the library (04);
- attaching the prepared chat on the fork's first send.

The Cursor adapter lives in `packages/provider-cursor`, with ACP in `packages/effect-acp` and
`packages/provider-acp`.

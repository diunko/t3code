# 04 · The library and the canary test

Cursor's chat store is private, undocumented and changes when the CLI updates itself. The design
answers that with two pieces:
- **a small library** that owns every byte T3 writes;
- **a real end-to-end canary** that a human or an agent runs on demand (each morning, or after a
  Cursor update) to confirm the library still matches Cursor.

## The library

**Working name:** `packages/cursor-agent-store`. It has no T3 dependencies, so it can be tested on
its own and replaced without touching T3.

**Responsibilities:**
- **Locate** a chat from a workspace path and chat id (02 "Where things live").
- **Read:** `meta`, the top node, the ordered message list with each message's role and parts, the
  turn nodes, `meta.json` and the transcript.
- **Check the format** before doing anything, and refuse unless all of these match what's known:
  - `meta.json.schemaVersion`;
  - the `meta` row's keys;
  - the top-node field set;
  - the message shapes;
  - `id == sha256(data)` for every blob read.

  The refusal says what didn't match.
- **Find a cut:** given the text of a user prompt (and its position among prompts when the same
  text repeats), return the index in the message list. Refuse if:
  - the match isn't unique and exact;
  - the cut isn't on a clean turn boundary (every `tool-call` before it has its `tool-result`
    before it);
  - the prompt is from before a Cursor-generated summary (see 05).
- **Render text:** the part before the cut, as text for the summary call. Same XML-style format as
  the fallback.
- **Build a compacted chat** from the source chat, the cut and the summary text:
  - the system and context blobs, then a summary user message blob, then the same kept blob ids;
  - a top node that keeps the source's other fields, with these updated or regenerated as decided
    (gaps below);
  - turn nodes, context accounting, `meta`, `meta.json` and the transcript JSONL, consistent with
    Cursor's own;
  - written to a temporary chat folder, then renamed into place, so nothing half-written is
    visible;
  - a deterministic chat id from a caller-supplied seed, so a retry can find and reuse a verified
    result.
- **Verify** a built chat by reading it back through the same reader and checking the expected
  message list.
- **Never modify an existing chat.**

**Gaps before the output matches Cursor's own** (each becomes a task):
1. **Turn nodes (`#8`):** decode their layout, then build correct ones for the summary turn and the
   kept turns.
2. **Context accounting (`#5`):** recompute it (or decide to zero it) so Cursor's meter and any
   automatic summarizing see the real size.
3. **Transcript JSONL:** write one for the new chat in Cursor's exact shape.
4. **Summary representation:** find how Cursor stores its own summaries (there's a
   `summarized_conversation` accounting category) and use the same shape if possible.
5. **Metadata:** `meta.json` timestamps; `meta` name and mode; `blobEncryptionKey` (reuse,
   regenerate, or leave out).
6. **Unknown top-node fields** (`#10`, `#38`, `#39`, `#46`, …): decide for each whether to copy,
   update or regenerate it.
7. **Locking:** read and honor whatever Cursor uses to stop concurrent writers. At minimum, never
   build while a `cursor-agent` process has the source chat open; T3 stops its session first.
8. **The summary message** itself: decide its exact text wrapper, by analogy with Claude's "This
   session is being continued…".

## Tests

- **Unit tests** on fixture chats, small real stores trimmed and anonymized: read, check the format
  (including refusals on modified fixtures), find a cut, build, verify. No network.
- **The canary** (below) against the real `cursor-agent`.

## The canary

A script or test file that is never part of CI, run with one command (for example
`vp run cursor:canary`).

**Steps:**
1. **Environment.** Check that `cursor-agent` is installed and logged in, and record its version.
   Use a temporary workspace and an Anthropic model (default: the cheapest Claude model listed by
   `cursor-agent --list-models`).
2. **Create a source chat.** Several turns with tool use: file reads, a search, and planted facts
   at the start, middle and end. Record the source chat's file hashes.
3. **Compact it with the library** at a middle prompt, using a fixed summary text (no summary
   call), which contains one planted fact found nowhere else.
4. **Check the files:** the library's own verification, `meta.json`, the transcript present, and
   the chat appears in Cursor's own listing (`cursor-agent` session listing or resume picker,
   whichever can be scripted).
5. **Resume** the compacted chat with the same model, with no tools allowed by instruction, and ask
   about the summary's planted fact and the kept part's planted facts.
6. **Check the answers,** the reported usage, and the context accounting after the turn (if Cursor
   rewrote `#5`, does it now reflect the compacted size?).
7. **Confirm the source chat is byte for byte unchanged.**
8. **Report:** one line per check, pass or fail, plus the version recorded in step 1. Exit non-zero
   on any failure.

**Cost and time:** about one minute, a few cents with the cheapest Claude model.

**Later additions:**
- a large-size case: a kept part of about 100k tokens;
- a summary call through Cursor itself;
- a model-switch case (05).

## Where T3 uses it

The Cursor adapter implements the compaction method from the Claude design using this library
(read, find the cut, render, summary call, build, verify) and attaches the prepared chat on the
fork's first send. Everything else on the T3 side is shared with the Claude implementation.

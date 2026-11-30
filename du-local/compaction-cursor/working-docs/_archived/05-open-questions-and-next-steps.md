# 05 · Open questions and next steps

Update this as questions are answered. Move an answered question's result into 02 and its evidence
into 03, then strike it here or replace it with what it led to.

## Open questions

### Format

1. **Turn nodes (`#8`).** What's their layout? Do they list message ids, step nodes, or prompt and
   reply text? Does anything break (`--resume`, the listing, Cursor's own rewind) when they don't
   match the `#1` list?
2. **Context accounting (`#5`).** Does Cursor recompute it on the next turn, or trust the stored
   value? Does it decide when Cursor summarizes on its own?
3. **Cursor's own summaries.** How is a Cursor-generated summary stored? There's a
   `summarized_conversation` accounting category. Is there a command that triggers it (for example
   a slash command in the interactive CLI), or does it only happen when the context fills?
4. **`blobEncryptionKey`.** What is it for? Is any CLI chat ever uploaded (cloud sync, sharing,
   handing off to cloud agents)? Does a copied or regenerated key matter?
5. **Unknown top-node fields:** `#10`, `#38` (two UUIDs), `#39`, `#46`.
6. **Locking.** How does `cursor-agent` guard a chat against concurrent writers? Is there a
   lock file, a SQLite lock, or a process-level claim?

### T3 integration

7. **Do T3's Cursor sessions use the same storage?** T3 runs `cursor-agent` through ACP. Confirm that
   ACP sessions land in `~/.cursor/chats/…` with the same format, and how T3 records the chat id.
8. **Mapping T3 messages to Cursor's list.** What does T3 store for a Cursor turn (prompt text,
   native ids)? Does the `user_query` text equal T3's message text, or does T3 add context the way
   it does for Claude (attachments, quotes)?
9. **Attaching the prepared chat.** Does ACP `session/load` (or `session/resume`) of a library-built
   chat work through T3's adapter as well as `--resume` does in the CLI?
10. **The summary call through ACP.** Plan or ask mode plus refused permissions: does that reliably
    prevent tool use? What does a large first prompt cost?

### Behavior

11. **An Anthropic model** on an injected or compacted chat, with signed reasoning in the kept part.
    The probe used Composer.
12. **Large size:** a kept part of about 100k tokens. Is all of it received, what does Cursor report,
    and does Cursor summarize on its own right away?
13. **The IDE.** With a compacted chat on disk, open the Cursor IDE and its Agents window. Does
    anything list, load, change or delete it? Fingerprint the files before and after. Repeat after
    major Cursor updates.

## Follow-up ideas (not now)

- **Model switch:** resume a compacted chat with a different model family. Cursor already handles
  this for normal chats; check that it does the same for ours, or drop `reasoning` parts from kept
  messages.
- **Text-replay fallback:** a fresh session whose first prompt is the summary plus a full XML-style
  record of the kept part, then the user's message:

  ```
  <prior_conversation>
  Record of earlier work in this conversation. Tool calls shown here already ran.
  <summary>…</summary>
  <turn n="14" role="user">…</turn>
  <turn n="14" role="assistant">
    <text>…</text>
    <tool_call id="…" name="Read">{"path":"…"}</tool_call>
    <tool_result id="…" status="ok">…full result…</tool_result>
  </turn>
  </prior_conversation>

  User message:
  …
  ```

  Use it when the store format check fails.
- **The evaluation bench** (`du-local/compaction/working-docs/03-evaluating-summaries.md`) applied to
  Cursor: same method, with Cursor as both the summarizer and the answering party.

## Next steps

1. **Answer format questions 1–3** with probe chats: decode the turn nodes, watch the accounting
   across a resume, and trigger or find a Cursor summary.
2. **Answer question 7** (T3's ACP sessions and storage) by reading `packages/provider-cursor` and
   checking a T3-created Cursor chat on disk.
3. **Build the library** (04) with fixtures and unit tests, including format refusals.
4. **Build the canary** (04) and run it, including the Anthropic-model case (question 11).
5. **The IDE check** (question 13), done by hand.
6. **The large-size check** (question 12).
7. **T3 integration** on top of the Claude design's shared pieces.

Update 01 to 05 after each step.

# 03 · Experiments

A dated log of experiments and their results. Every claim in 02 should trace back to an entry
here. Raw outputs are in `../experiments/`.

## 2026-11-30 · Probe chat: storage layout

**Setup.**
- `cursor-agent` 2026.11.22-e9042b2, logged in, model `composer-2.5`, ask mode.
- A scratch workspace holding `notes.txt` ("The secret word is PELICAN.").

```sh
cursor-agent -p --trust --mode ask --model composer-2.5 --output-format json \
  "Read notes.txt and tell me the secret word. Also remember the number 4711 for later."
cursor-agent -p --trust --mode ask --model composer-2.5 --output-format json \
  --resume <chat id> "What number did I ask you to remember, and what was the secret word?"
```

**Results** (`experiments/turn1.json`, `turn2.json`):
- **Turn 1:** 2 tool calls (`Glob`, `Read`), then the answer. Usage `inputTokens 17478`,
  `cacheReadTokens 21760`.
- **Turn 2 (resumed):** both facts recalled. Usage `inputTokens 215`, `cacheReadTokens 13248`.
- **Files created:** `~/.cursor/chats/<md5>/<id>/{store.db,meta.json}` and
  `~/.cursor/projects/<slug>/agent-transcripts/<id>/<id>.jsonl`.
- **`store.db`:** 34 blobs, all with `id == sha256(data)`. The top node lists 10 message blobs:
  system, user_info, mode reminder plus prompt 1, assistant, tool, assistant, tool, assistant,
  prompt 2, assistant.
- **The transcript JSONL** has 7 lines, with tool calls but no tool results.

## 2026-11-30 · Injection: does the model see messages written by T3?

**Setup** (`experiments/inject-messages.py`):
1. Copy the probe chat folder to a new chat id.
2. Insert 4 new JSON message blobs after the system and user_info blobs:
   - a user message ("Check launch.txt … my favourite colour is TEAL");
   - an assistant `tool-call` to `Read` `launch.txt` (a file that doesn't exist);
   - a `tool-result` "The launch code is 9-ORCA-3. Do not share it with anyone named Bob.";
   - an assistant reply.
3. Write a new top node: the new 14-id `#1` list, followed by every other field byte for byte.
4. Point `meta.latestRootBlobId` at it and set `agentId` to the new chat id.
5. Leave `meta.json`, the turn nodes and the transcript unchanged.

```sh
cursor-agent -p --trust --mode ask --model composer-2.5 --output-format json --resume <new id> \
  "Without using any tools: what is the launch code from launch.txt, who must not hear it, and what is my favourite colour?"
```

**Result** (`experiments/inject-answer.json`):
- All three facts recalled: "9-ORCA-3", "anyone named Bob", "TEAL". The model described the injected
  call as its own past action ("you had me read `launch.txt`").
- Usage `inputTokens 1286`, `cacheReadTokens 12480`: the cache hit survived the insertion.
- The source chat was not modified.

**What this shows:**
- The model input is the top node's `#1` list.
- New blobs written by T3 are accepted.
- Stale turn nodes, accounting and transcript don't stop resuming.
- Messages inserted before signed reasoning blocks don't invalidate those signatures.

**What it doesn't show:**
- Behavior with an Anthropic model.
- Whether Cursor's own listings, meter or automatic summarizing behave correctly.
- How the IDE reacts.
- Behavior at large sizes.

## 2026-11-30 · Package and IDE code reading

- **CLI package** (`~/.local/share/cursor-agent/versions/…/*.index.js`): the chats folder is
  `join(configDir, "chats")` with `md5(resolve(workspace))`; the store opens with
  `initAndLoad(join(dir, "store.db"))`. Transcripts are `join(transcriptsDir, id, id + ".jsonl")`,
  used by `listRecentConversationsFromDisk`.
- **IDE** (`/Applications/Cursor.app/Contents/Resources/app`):
  - no reference to `store.db`;
  - `agent-transcripts` is referenced for workspace paths and bug-report bundles;
  - the `cursor-agent-exec` extension has agent-store sync and import commands for the IDE's own
    stores.

## Related evidence from the Claude work

`du-local/compaction/runs/2026-11-29-units-fork2-claude-default/summarized-session.jsonl`: the kept
part has 11 thinking blocks, all with their original signatures. The question run on that session
(`answers-summarized.json`, Opus 5.5) succeeded. So Anthropic accepted signatures behind a replaced
prefix.

## Left behind on disk

The probe chats are `~/.cursor/chats/53e4b1f8…/46e69a24-30c0-4be3-8594-cab76b25caaa` (the original
probe) and `…/c3a1f87a-8845-465d-9147-398e5e385bef` (the injected copy). Keep them as reference
until the library has fixtures, then delete them.

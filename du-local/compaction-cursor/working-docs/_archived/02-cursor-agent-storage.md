# 02 · Cursor agent storage: what we know

Observed with `cursor-agent` **2026.11.22-e9042b2** (macOS arm64), installed to
`~/.local/share/cursor-agent/versions/…` by Cursor's official installer, with the `agent` and
`cursor-agent` symlinks in `~/.local/bin`. The CLI updates itself, so every fact here is tied to that
version until the canary (04) confirms it again. The evidence is in [03](./03-experiments.md).

## Where things live

| What | Path | Format |
|---|---|---|
| Chat state | `~/.cursor/chats/<md5 of the absolute workspace path>/<chat id>/store.db` | SQLite |
| Chat metadata | `~/.cursor/chats/<md5>/<chat id>/meta.json` | JSON |
| Readable transcript | `~/.cursor/projects/<workspace slug>/agent-transcripts/<chat id>/<chat id>.jsonl` | JSONL |
| CLI config | `~/.cursor/cli-config.json` | JSON |

- The workspace slug is the absolute path with `/` replaced by `-` and the leading separator
  dropped, for example `private-tmp-…-scratchpad-cursor-probe`.
- The chat id is a UUID. It's what `cursor-agent --resume <id>` takes, and what `--output-format
  json` reports as `session_id`.

## `store.db`

Two tables:

```sql
CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB);
CREATE TABLE meta  (key TEXT PRIMARY KEY, value TEXT);
```

- **`blobs.id` is `sha256(data)` in hex.** Verified for all 34 blobs of a probe chat. Blobs are
  immutable and content-addressed: changed content means a new row with a new id.
- **`meta`** has one row, key `'0'`. Its value is **hex-encoded JSON**:

  ```json
  { "agentId": "<chat id>", "latestRootBlobId": "<blob id>", "name": "New Agent",
    "createdAt": 1796050319583, "mode": "search", "isRunEverything": false,
    "blobEncryptionKey": "<64 hex chars>" }
  ```

  `latestRootBlobId` selects the current top node. The purpose of `blobEncryptionKey` is unknown:
  local blobs are stored unencrypted, so it may be for cloud sync (05).
- The live database may have write-ahead-log files beside it. Opening it read-only in place failed
  ("unable to open database file"), while copying `store.db` and opening the copy worked. Writers
  must respect Cursor's locking (05).

### Message blobs: JSON

Each conversation message is one blob of JSON, in a shape like the Vercel AI SDK's message format:

```json
{"role":"system","content":"You are an AI coding assistant, powered by Composer. …"}
{"role":"user","content":"<user_info>\nOS Version: …\nWorkspace Path: …"}
{"role":"user","content":[
  {"type":"text","text":"\n<system_reminder>\nAsk mode is active. …</system_reminder>"},
  {"type":"text","text":"<timestamp>Monday, Nov 30, 2026, 3:52 PM (UTC+1)</timestamp>\n<user_query>\nRead notes.txt …\n</user_query>"}]}
{"role":"assistant","content":[
  {"type":"reasoning","text":"","signature":"v2jCwKCl…"},
  {"type":"tool-call","toolCallId":"call-…","toolName":"Glob","args":{…}}]}
{"role":"tool","content":[
  {"type":"tool-result","toolCallId":"call-…","toolName":"Glob","result":"…","experimental_content":[…]}]}
```

- **System prompt:** one `system` blob (2.6 KB in the probe).
- **Environment context:** a `user` blob with `<user_info>`, workspace and tool namespaces (37.8 KB
  in the probe).
- **User prompts:** a `user` message whose parts include an optional mode reminder
  (`<system_reminder>…`) and `<timestamp>…</timestamp>\n<user_query>\n…\n</user_query>`.
- **Assistant turns:** `reasoning` parts (empty `text` plus a `signature`, i.e. hidden reasoning
  carried in the signature), `text` parts and `tool-call` parts.
- **Tool results:** `role: "tool"`, matched to calls by `toolCallId`. **Results are stored here in
  full**, unlike the transcript JSONL.

### Structure blobs: binary (protobuf)

The top node (named by `latestRootBlobId`) decodes as protobuf. Field numbers as observed; names
are ours:

| Field | Content | Notes |
|---|---|---|
| `#1` (repeated, 32 bytes) | **Ordered message blob ids**: the message list sent to the model | Verified: changing this list changes what the model sees (03) |
| `#5` | **Context accounting**: used tokens (`13549`), window (`200000`), then categories (`system_prompt`, `tools`, `rules`, `skills`, `mcp`, `subagents`, `summarized_conversation`, `conversation`), each with what looks like a token count and a character count | Cursor's context meter; possibly also used to decide when to summarize. Becomes stale when messages change. |
| `#8` (repeated, 32 bytes) | Ids of **per-turn nodes** (2 in a 2-turn chat) | Layout not decoded yet (05) |
| `#9` | `file://` workspace URI | |
| `#10` | int (`2`) | Maybe the turn count |
| `#18` | Workspace path | |
| `#22` | `"cli"` | Origin |
| `#26` | Timestamp (ms) | |
| `#27` | Time zone (`Europe/Berlin`) | |
| `#38` (repeated) | UUIDs | Unknown: request or turn ids? |
| `#39`, `#46` | ints | Unknown |

Other small binary blobs are turn and step nodes. They start with `0a 20 <32-byte id>` and embed the
prompt and reply text in later fields. Not decoded yet.

### `meta.json`

```json
{"schemaVersion":1,"createdAtMs":…,"hasConversation":true,"updatedAtMs":…,"cwd":"<workspace path>"}
```

`schemaVersion` is the version guard for the library (04).

## Transcript JSONL

One JSON object per line:

```json
{"role":"user","message":{"content":[{"type":"text","text":"<timestamp>…</timestamp>\n<user_query>\n…\n</user_query>"}]}}
{"role":"assistant","message":{"content":[{"type":"tool_use","name":"Glob","input":{…}}]}}
{"role":"assistant","message":{"content":[{"type":"text","text":"…"}]}}
{"type":"turn_ended","status":"success"}
```

- **No tool results and no reasoning.** It's a readable record, not the state used for resuming.
- The CLI lists recent conversations from these folders (`listRecentConversationsFromDisk`), and
  feeds them to conversation classification.
- The IDE reads the same `agent-transcripts` folders too (see below). A compacted chat should get a
  transcript written exactly in this shape.

## The Cursor IDE

- **The IDE's code never references `store.db` or `~/.cursor/chats`.** It has its own stores
  (`composerIndex`, `agentBlobs`, `agentCheckpoints`, … in its storage report).
- **Its bundled extension `cursor-agent-exec`** manages IDE "agent stores", syncs them with
  Cursor's servers (`agent-stores`, `shared-agent-stores`, `/cursor/stores`), and has commands such
  as `importLocalAgentStoreIntoProject(sourceConversationId, projectConversationId)`, with exclusive
  mutation claims and locks. No path to the CLI's chats was found.
- **`~/.cursor/projects/<slug>/agent-transcripts/` is shared:** the IDE uses it for workspace path
  checks and bug-report bundles.
- **Conclusion so far:** the IDE probably doesn't load CLI chat stores, but that isn't proven. One
  manual check is planned (05). Only new chats are ever written, so existing chats can't be damaged
  either way.

## Reasoning signatures

- A `reasoning` part's `signature` is per block, issued by the model provider, and seals that
  block's own content.
- It doesn't depend on the prefix. In Cursor, inserting messages *before* signed assistant messages
  worked (03). In the Claude compaction, a session whose kept part has 11 signed thinking blocks
  after a replaced prefix was resumed successfully with Opus 5.5 (`du-local/compaction/runs/…`).
- What matters is the model family: signatures are checked by the provider that produced them.
  With Anthropic models only (01), kept blobs are reused unchanged. Switching models is a follow-up
  (05).

## Prompt cache

Resuming a chat reported `cacheReadTokens` of about 13k against about 200 to 1,300 new input
tokens. Messages inserted after the unchanged system and context blobs kept the cache hit (03).
Keeping the system and context blobs first and unchanged is what preserves caching for a compacted
chat.

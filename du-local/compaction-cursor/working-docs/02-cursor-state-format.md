# 02 · Cursor agent state: what we know

Observed with `@cursor/sdk` **1.2.0** (as pinned by T3) and the `cursor-agent` CLI
**2026.11.22-e9042b2**, both on macOS arm64, on 2026-11-30. Both write the same format. Evidence is
in [03](./03-experiments.md). The format is private and changes with releases, so the canary (04)
re-checks it.

## Where state lives

| Writer | Location | Store kind |
|---|---|---|
| SDK, default (what T3 uses) | `~/.cursor/projects/<workspace slug>/sdk-agent-store/<hash>/` (`getDefaultSdkStateRoot(workspace)`) | **SQLite**: `index.db` (tables `agents`, `runs`, `run_events`; WAL mode) plus `agents/agent-<hash>/store.db` per agent (blobs, as in the CLI). Open with `SqliteLocalAgentStore.open({ workspaceRef, stateRoot })` from `@cursor/sdk/sqlite`. |
| SDK, explicit store | Anything passed as `local.store`: `new JsonlLocalAgentStore(dir)`, or `SqliteLocalAgentStore.open({ workspaceRef, stateRoot })` from `@cursor/sdk/sqlite` | JSONL or SQLite |
| `cursor-agent` CLI | `~/.cursor/chats/<md5 of the workspace path>/<chat id>/store.db` and `meta.json` | SQLite |
| Readable CLI transcript | `~/.cursor/projects/<slug>/agent-transcripts/<id>/<id>.jsonl` | JSONL, no tool results |
| SDK credentials (scripts) | `~/.cursor/sdk/auth.json` (`getDefaultSdkAuthPath()`), or `CURSOR_API_KEY` | T3 uses its own secret store instead |

- Workspace slug: the absolute path with `/` replaced by `-` and the leading separator dropped.
- SDK agent ids look like `agent-<uuid>`; CLI chat ids are bare UUIDs.

## Store contents (SDK names)

`LocalAgentStore` has four collections:
- **`agents`**: one document per agent: `agentId`, `cwd`, `status`, `activeRunId`, `name`,
  timestamps, `sdkMetadata` (`blobEncryptionKey`, `initialMode`), and
  `latestCheckpoint: { schemaVersion: 1, rootBlobId }`.
- **`checkpoints`**: the blobs, keyed by `(agentId, blobId)`. **Blob ids are `sha256(data)`.** The
  JSONL store writes `{agentId, blobId, dataBase64}` lines. The SQLite CLI store writes
  `blobs(id, data)`.
- **`runs`**: one per `send`: status, request id, usage, start and latest checkpoint refs.
- **`runEvents`**: the streamed events of each run.

JSONL file names (`JSONL_LOCAL_AGENT_STORE_FILES`): `agents.ndjson`, `checkpoints.ndjson`,
`runs.ndjson`, `run_events.ndjson`.

**Blobs are stored per agent.** A new agent that reuses another's messages needs those blobs copied
into its own namespace. Content addressing makes that a plain copy, with the same ids.

## The checkpoint (root node)

The root blob is protobuf. `checkpointStore.loadLatest(agentId)` decodes it into an object with
named fields, typed `unknown` in the public API. The class has `clone()` and `toBinary()`, and
`saveCheckpoint(agentId, state)` encodes it, stores it, and updates the agent's `latestCheckpoint`.

| SDK field | CLI field number (02 archive) | Meaning |
|---|---|---|
| `rootPromptMessagesJson` | `#1` | **Ordered message blob ids sent to the model** (32-byte ids) |
| `tokenDetails` | `#5` | Context accounting: `usedTokens`, `maxTokens`, `breakdown`, `promptContextUsageTree`. Recomputed every turn (03). |
| `turns` | `#8` | Turn nodes, for display (below) |
| `previousWorkspaceUris` | `#9` | |
| `mode` | | `1` = ask in the probes |
| `agentType` | `#22` (`"cli"` in the CLI) | `"ide"` for SDK agents |
| `conversationStartedTimestampMs`, `conversationStartedTimeZone` | `#26`, `#27` | |
| `summary` | | Ref to a summary node, set by native summarizing |
| `summaryArchives` | | Refs to archived pre-summary state, set by native summarizing |
| `messageCountAtLastCompaction` | `#37` | Number of leading messages that end with the summary (`3`); stays fixed as the conversation continues. `undefined` on an agent never compacted |
| `readPaths`, `fileStates`, `fileStatesV2`, `plans`, `todos`, `pendingToolCalls`, `subagent*`, … | | Other agent state, copied unchanged |

- **`loadLatest` returns `null`** for an agent with no checkpoint yet (a fresh `Agent.create`).
- **The root's own id** is `sha256(toBinary())`, as for every blob; `saveCheckpoint` returns it as
  `{ blobId: <hex>, storeKind: "local-agent-store" }`.
- **Other root fields** in 1.2.0: `todos`, `pendingToolCalls`, `previousWorkspaceUris`, `fileStates`,
  `fileStatesV2`, `summaryArchives`, `turnTimings`, `subagentStates`, `selfSummaryCount`,
  `readPaths`, `plans`, `trackedGitRepoBranches`, `communicateUpdateHistory`, `subagentThreads`,
  `recentUserMessageIds`, `mentionedAgentIds`, `durableSkillBlocks`, `voiceCall*`, and more.

`getFullConversation(agentId)` returns a related view (`rootPromptMessagesJson`, `turns`,
`summaryArchives`, …).

## Message blobs (JSON)

```json
{"role":"system","content":"You are an AI coding assistant, powered by Composer. …",
 "providerOptions":{"cursor":{"systemPromptFingerprint":{…,"model":"composer-2.5",…}}}}
{"role":"user","content":"<user_info>…","providerOptions":{"cursor":{"requestContextCompleteness":{…}}}}
{"role":"user","content":[{"type":"text","text":"<system_reminder>…"},
  {"type":"text","text":"<timestamp>…</timestamp>\n<user_query>\n…\n</user_query>"}],
 "providerOptions":{"cursor":{"requestId":"<uuid>"}}}
{"role":"assistant","content":[{"type":"reasoning","text":"","signature":"…"},
  {"type":"tool-call","toolCallId":"…","toolName":"Read","args":{…}}],
 "providerOptions":{"cursor":{"modelProviderMessageId":"msg_…"}}}
{"role":"tool","content":[{"type":"tool-result","toolCallId":"…","toolName":"Read","result":"…"}]}
```

- **System prompt:** carries a fingerprint of the model, mode, tools and rules.
- **System prompt and context (`<user_info>`): regenerated every turn.** In a turn's start
  checkpoint, positions 0–1 differ from the latest state; every conversation message after them is
  identical by id (03).
- **T3 Cursor prompts:** T3 appends its own instructions inside `<user_query>` (for example
  `…</pull_request_linking>`). Each run's `requestId` equals its prompt message's
  `providerOptions.cursor.requestId`.
- **User prompts:** an optional mode reminder plus `<timestamp>` and `<user_query>`, and a request id.
- **Assistant messages:** `reasoning` (empty text plus a signature), `text` and `tool-call` parts.
- **Tool results:** stored in full.

## The native summary

Produced by `agent.summarize()` (SDK) or `/summarize` (interactive CLI only; in print mode it's sent
as an ordinary prompt):

```json
{"role":"user",
 "content":[{"type":"text","text":"[Previous conversation summary]: Summary:\n1. Primary Request and Intent:\n…\n9. …"}],
 "providerOptions":{"cursor":{"isSummary":true}}}
```

- **Same nine sections as Claude Code's compaction prompt.** The current mode reminder is appended.
- **State after summarizing:** messages are system, context, summary, then whatever follows;
  `messageCountAtLastCompaction = 3`; `summary` and `summaryArchives` are set; **all original turn
  nodes are kept**, so the full history still shows.

## Turn nodes (display history)

A turn node (protobuf) holds:
- a prompt node, with the prompt text and the turn UUID;
- ordered step nodes: reasoning **text** with timing, tool calls with their arguments, reply text;
- the request id;
- an opaque token;
- a list of tool names.

The model never sees turn nodes. A compacted agent keeps all of them, as native summarizing does.

## Reasoning signatures

Per reasoning block, issued by the model provider, and independent of the prefix. Messages inserted
before signed blocks were accepted (CLI probe). An Anthropic session with 11 signed thinking blocks
after a replaced prefix was accepted (Claude work). With Anthropic-only use, kept blobs are reused
unchanged. Model switches are a follow-up (05).

## The Cursor IDE

The IDE doesn't reference CLI or SDK stores. It has its own agent stores (`cursor-agent-exec`
extension: sync, import, locks). It shares `~/.cursor/projects/<slug>/agent-transcripts/` with the
CLI. SDK agents are under `~/.cursor/projects/<slug>/sdk-agent-store/`, in the same project folder;
whether the IDE ever reads that is unknown (05). Only new agents are written, so existing ones are
never at risk.

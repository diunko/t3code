/**
 * "Fork and compact up to here" for Claude: resolve the cut in a session's transcript, then
 * build an ordinary session holding a summary followed by verbatim copies of the kept entries.
 * Pure functions over parsed JSONL; ClaudeAdapterV2 does the I/O.
 */
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Session ids must be derivable in pure code.
import * as NodeCrypto from "node:crypto";

export type ClaudeTranscriptEntry = Readonly<Record<string, unknown>>;

/** What `getSessionMessages` returns per message: Claude's own live chain. */
export interface ClaudeLiveChainMessage {
  readonly type: string;
  readonly uuid: string;
  readonly message: unknown;
}

export type ClaudeForkCompactionRefusal = { readonly refusal: string };

const refuse = (refusal: string): ClaudeForkCompactionRefusal => ({ refusal });

export const isClaudeForkCompactionRefusal = (
  value: unknown,
): value is ClaudeForkCompactionRefusal =>
  typeof value === "object" && value !== null && "refusal" in value;

// From Claude Code's "summarize up to here" prompt; the last paragraph is ours.
export const CLAUDE_FORK_COMPACTION_PROMPT = `CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.

Your task is to create a detailed summary of this conversation. This summary will be placed at the start of a continuing session; newer messages that build on this context will follow after your summary (you do not see them here). Summarize thoroughly so that someone reading only your summary and then the newer messages can fully understand what happened and continue the work.
Your summary should include the following sections:
1. Primary Request and Intent: Capture the user's explicit requests and intents in detail
2. Key Technical Concepts: List important technical concepts, technologies, and frameworks discussed.
3. Files and Code Sections: Enumerate specific files and code sections examined, modified, or created. Include full code snippets where applicable and include a summary of why this file read or edit is important.
4. Errors and fixes: List errors encountered and how they were fixed.
5. Problem Solving: Document problems solved and any ongoing troubleshooting efforts.
6. All user messages: List ALL user messages that are not tool results. Preserve any security-relevant instructions or constraints verbatim so they remain in effect after compaction.
7. Pending Tasks: Outline any pending tasks.
8. Work Completed: Describe what was accomplished by the end of this portion.
9. Context for Continuing Work: Summarize any context, decisions, or state that would be needed to understand and continue the work in subsequent messages.
Here's an example of how your output should be structured:
<example>
<analysis>
[Your thought process, ensuring all points are covered thoroughly and accurately]
</analysis>
<summary>
1. Primary Request and Intent:
   [Detailed description]
2. Key Technical Concepts:
   - [Concept 1]
   - [Concept 2]
3. Files and Code Sections:
   - [File Name 1]
      - [Summary of why this file is important]
      - [Important Code Snippet]
4. Errors and fixes:
    - [Error description]:
      - [How you fixed it]
5. Problem Solving:
   [Description]
6. All user messages:
    - [Detailed non tool use user message]
7. Pending Tasks:
   - [Task 1]
8. Work Completed:
   [Description of what was accomplished]
9. Context for Continuing Work:
   [Key context, decisions, or state needed to continue the work]
</summary>
</example>
Please provide your summary following this structure, ensuring precision and thoroughness in your response.
For this reply only: write what the instructions above ask for, with the summary inside <summary></summary> tags. Every message before those instructions, the newest one included, is conversation to summarize: do not answer it, and do not do the work that it asks for. What it says on how to summarize still holds. This paragraph is about how to write this summary. The user did not write it.`;

const CLAUDE_FORK_COMPACTION_SUMMARY_LEAD =
  "This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\nSummary:\n";

export function extractClaudeSummary(reply: string): string | undefined {
  const body = reply.match(/<summary>([\s\S]*)<\/summary>/)?.[1]?.trim();
  return body === undefined || body.length === 0 ? undefined : body;
}

export function parseClaudeTranscript(text: string): Array<ClaudeTranscriptEntry> {
  const entries: Array<ClaudeTranscriptEntry> = [];
  for (const line of text.split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        entries.push(parsed as ClaudeTranscriptEntry);
      }
    } catch {
      // Claude's own loader skips torn lines too; a needed entry then fails a later check.
    }
  }
  return entries;
}

const stringField = (entry: ClaudeTranscriptEntry, key: string): string | undefined => {
  const value = entry[key];
  return typeof value === "string" ? value : undefined;
};

const forkedFromOf = (entry: ClaudeTranscriptEntry) => {
  const value = entry.forkedFrom;
  if (typeof value !== "object" || value === null) return undefined;
  const { sessionId, messageUuid } = value as Record<string, unknown>;
  return typeof sessionId === "string" && typeof messageUuid === "string"
    ? { sessionId, messageUuid }
    : undefined;
};

/**
 * Finds the entry in the current session that is the cursor or a copy of it. `chain` runs from
 * the current session up to the one the cursor was recorded in; each fork level is one exact
 * `forkedFrom` hop, since Claude's fork records the immediate parent's copy.
 */
export function resolveClaudeCursor(input: {
  readonly cursor: string;
  readonly chain: ReadonlyArray<{
    readonly sessionId: string;
    readonly entries: ReadonlyArray<ClaudeTranscriptEntry>;
  }>;
}): string | ClaudeForkCompactionRefusal {
  const notFound = refuse(
    "The point before this message isn't in the thread's Claude transcript, so it can't be compacted exactly.",
  );
  if (input.chain.length === 0) return notFound;
  let id = input.cursor;
  for (let level = input.chain.length - 2; level >= 0; level--) {
    const parentSessionId = input.chain[level + 1]!.sessionId;
    const copies = input.chain[level]!.entries.filter((entry) => {
      const forkedFrom = forkedFromOf(entry);
      return forkedFrom?.sessionId === parentSessionId && forkedFrom.messageUuid === id;
    });
    const copy = copies.length === 1 ? stringField(copies[0]!, "uuid") : undefined;
    if (copy === undefined) return notFound;
    id = copy;
  }
  return input.chain[0]!.entries.some((entry) => entry.uuid === id) ? id : notFound;
}

function contentBlocks(message: unknown): ReadonlyArray<Record<string, unknown>> | string | null {
  if (typeof message !== "object" || message === null) return null;
  const content = (message as Record<string, unknown>).content;
  if (typeof content === "string") return content;
  return Array.isArray(content)
    ? content.filter(
        (block): block is Record<string, unknown> => typeof block === "object" && block !== null,
      )
    : null;
}

/** A user message a person typed, as opposed to a tool result carried as a user message. */
function promptText(entry: ClaudeLiveChainMessage): string | undefined {
  if (entry.type !== "user") return undefined;
  const blocks = contentBlocks(entry.message);
  if (typeof blocks === "string") return blocks;
  if (blocks === null || blocks.some((block) => block.type === "tool_result")) return undefined;
  const texts = blocks.flatMap((block) =>
    block.type === "text" && typeof block.text === "string" ? [block.text] : [],
  );
  return texts.length === 0 ? undefined : texts.join("\n");
}

const normalizeText = (text: string) => text.trim().replace(/\s+/g, " ");

/**
 * Checks the cut against Claude's live chain and returns the raw entries to keep: everything
 * after the cut through `headUuid`, attachments and tool results included.
 */
export function planClaudeCompactedSession(input: {
  readonly entries: ReadonlyArray<ClaudeTranscriptEntry>;
  readonly liveChain: ReadonlyArray<ClaudeLiveChainMessage>;
  readonly cutUuid: string;
  readonly headUuid: string;
  readonly cutMessageText: string;
}):
  | {
      readonly kept: ReadonlyArray<ClaudeTranscriptEntry>;
      /** How many live-chain messages the kept part holds. */
      readonly liveCount: number;
    }
  | ClaudeForkCompactionRefusal {
  const cutIndex = input.liveChain.findIndex((message) => message.uuid === input.cutUuid);
  if (cutIndex < 0) {
    return refuse(
      "Claude no longer has this point in its live conversation, for example after an earlier compaction.",
    );
  }
  const headIndex = input.liveChain.findIndex((message) => message.uuid === input.headUuid);
  if (headIndex <= cutIndex) {
    return refuse("The thread's latest turn isn't after this message in Claude's conversation.");
  }
  if (input.liveChain[cutIndex]!.type !== "assistant") {
    return refuse("The turn before this message didn't end cleanly, so the cut would split it.");
  }
  const next = input.liveChain[cutIndex + 1]!;
  const nextPrompt = promptText(next);
  const expected = normalizeText(input.cutMessageText);
  if (
    nextPrompt === undefined ||
    expected.length === 0 ||
    !normalizeText(nextPrompt).includes(expected)
  ) {
    return refuse("Claude's transcript doesn't show this message right after the cut.");
  }

  const byUuid = new Map<string, ClaudeTranscriptEntry>();
  for (const entry of input.entries) {
    const uuid = stringField(entry, "uuid");
    if (uuid !== undefined) byUuid.set(uuid, entry);
  }
  const kept: Array<ClaudeTranscriptEntry> = [];
  for (let id: string | undefined = input.headUuid; id !== input.cutUuid;) {
    const entry: ClaudeTranscriptEntry | undefined = id === undefined ? undefined : byUuid.get(id);
    if (entry === undefined || kept.length > input.entries.length) {
      return refuse("Claude's transcript is missing entries between this message and the end.");
    }
    kept.push(entry);
    id = stringField(entry, "parentUuid");
    // getSessionMessages can still list messages from before a compaction boundary.
    if (id === undefined) {
      return refuse("This message is from before an earlier compaction, so it can't be the cut.");
    }
  }
  return { kept: kept.reverse(), liveCount: headIndex - cutIndex };
}

const UUID_NAMESPACE = Buffer.from("6f1c2a5e9d3b4c7a8e2f1a0b9c8d7e6f", "hex");

/** RFC 4122 version 5: the same name always gives the same UUID. */
function claudeForkCompactionUuid(name: string): string {
  const hash = NodeCrypto.createHash("sha1").update(UUID_NAMESPACE).update(name).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const claudeForkCompactionSessionId = (requestId: string) =>
  claudeForkCompactionUuid(`session:${requestId}`);

/** The new session's entries: one summary message, then copies made the way Claude forks. */
export function buildClaudeCompactedSession(input: {
  readonly kept: ReadonlyArray<ClaudeTranscriptEntry>;
  readonly sourceSessionId: string;
  readonly sessionId: string;
  readonly summary: string;
  readonly sourceTranscriptPath: string;
}): {
  readonly entries: ReadonlyArray<ClaudeTranscriptEntry>;
  readonly summaryUuid: string;
  readonly headUuid: string;
} {
  const newUuid = (uuid: string) => claudeForkCompactionUuid(`${input.sessionId}:${uuid}`);
  const summaryUuid = newUuid("summary");
  const template = input.kept[0]!;
  const summaryEntry: ClaudeTranscriptEntry = {
    parentUuid: null,
    isSidechain: false,
    userType: "external",
    cwd: template.cwd,
    sessionId: input.sessionId,
    version: template.version,
    gitBranch: template.gitBranch,
    entrypoint: template.entrypoint,
    type: "user",
    uuid: summaryUuid,
    timestamp: template.timestamp,
    message: {
      role: "user",
      content: `${CLAUDE_FORK_COMPACTION_SUMMARY_LEAD}${input.summary}\n\nIf you need specific details from before the summary (like exact code snippets, error messages, or content you generated), read the full transcript at: ${input.sourceTranscriptPath}`,
    },
  };
  const copies = input.kept.map((entry, index) => {
    const uuid = stringField(entry, "uuid")!;
    const parentUuid = stringField(entry, "parentUuid");
    const message = entry.message;
    // Copied usage would make Claude report the pre-summary size, and may compact it at once.
    const withoutUsage =
      entry.type === "assistant" && typeof message === "object" && message !== null
        ? (() => {
            const { usage: _usage, ...rest } = message as Record<string, unknown>;
            return { message: rest };
          })()
        : {};
    return {
      ...entry,
      ...withoutUsage,
      uuid: newUuid(uuid),
      parentUuid: index === 0 || parentUuid === undefined ? summaryUuid : newUuid(parentUuid),
      sessionId: input.sessionId,
      forkedFrom: { sessionId: input.sourceSessionId, messageUuid: uuid },
    };
  });
  return {
    entries: [summaryEntry, ...copies],
    summaryUuid,
    headUuid: copies.at(-1)!.uuid,
  };
}

/** The built session as Claude reads it: the summary first, ending at the copied head. */
export function verifyClaudeCompactedSession(input: {
  readonly liveChain: ReadonlyArray<ClaudeLiveChainMessage>;
  readonly summaryUuid: string;
  readonly headUuid: string;
  readonly expectedLength: number;
}): boolean {
  return (
    input.liveChain.length === input.expectedLength &&
    input.liveChain[0]?.uuid === input.summaryUuid &&
    input.liveChain.at(-1)?.uuid === input.headUuid
  );
}

/** The summary text of a session this module built, for reusing it on an effect retry. */
export function claudeCompactedSessionSummary(
  entries: ReadonlyArray<ClaudeTranscriptEntry>,
): string | undefined {
  const content = contentBlocks(entries[0]?.message);
  if (typeof content !== "string" || !content.startsWith(CLAUDE_FORK_COMPACTION_SUMMARY_LEAD)) {
    return undefined;
  }
  const body = content.slice(CLAUDE_FORK_COMPACTION_SUMMARY_LEAD.length);
  const end = body.lastIndexOf("\n\nIf you need specific details from before the summary");
  return end < 0 ? undefined : body.slice(0, end);
}

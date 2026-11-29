import { describe, expect, it } from "vite-plus/test";

import {
  buildClaudeCompactedSession,
  claudeCompactedSessionSummary,
  claudeForkCompactionSessionId,
  extractClaudeSummary,
  parseClaudeTranscript,
  planClaudeCompactedSession,
  resolveClaudeCursor,
  verifyClaudeCompactedSession,
  type ClaudeLiveChainMessage,
  type ClaudeTranscriptEntry,
} from "./ClaudeForkCompaction.ts";

// A session shaped like Claude's: prompt, tool call, tool result, attachment, answer, next prompt.
const entry = (
  uuid: string,
  parentUuid: string | null,
  type: string,
  content: unknown,
  extra: Record<string, unknown> = {},
): ClaudeTranscriptEntry => ({
  uuid,
  parentUuid,
  type,
  sessionId: "source",
  cwd: "/repo",
  version: "2.1.0",
  gitBranch: "main",
  entrypoint: "sdk-ts",
  timestamp: "2026-01-01T00:00:00.000Z",
  ...(type === "attachment" ? { attachment: content } : { message: { role: type, content } }),
  ...extra,
});

const usage = { input_tokens: 300_000, output_tokens: 10 };
const assistant = (uuid: string, parent: string, text: string): ClaudeTranscriptEntry =>
  entry(uuid, parent, "assistant", [{ type: "text", text }], {
    message: { role: "assistant", content: [{ type: "text", text }], usage },
  });

const source: ReadonlyArray<ClaudeTranscriptEntry> = [
  entry("u1", null, "user", "Plan the feature"),
  assistant("a1", "u1", "Here is the plan."),
  entry("u2", "a1", "user", [
    { type: "text", text: "Now  build\n it" },
    { type: "image", source: { type: "base64", data: "" } },
  ]),
  entry("a2", "u2", "assistant", [{ type: "tool_use", id: "t1", name: "Read", input: {} }]),
  entry("r2", "a2", "user", [{ type: "tool_result", tool_use_id: "t1", content: "file" }]),
  entry("at2", "r2", "attachment", { type: "edited_text_file" }),
  assistant("a3", "at2", "Built."),
  { type: "custom-title", title: "not part of the chain" },
];
const sourceText = source.map((row) => JSON.stringify(row)).join("\n");

// getSessionMessages drops attachments, keeps tool results.
const liveChain = (entries: ReadonlyArray<ClaudeTranscriptEntry>): Array<ClaudeLiveChainMessage> =>
  entries
    .filter((row) => (row.type === "user" || row.type === "assistant") && row.uuid !== undefined)
    .map((row) => ({ type: row.type as string, uuid: row.uuid as string, message: row.message }));

/** What Claude's fork writes: new ids, the parent's copy recorded in `forkedFrom`. */
function forkOf(
  entries: ReadonlyArray<ClaudeTranscriptEntry>,
  parentSessionId: string,
  prefix: string,
): Array<ClaudeTranscriptEntry> {
  return entries
    .filter((row) => typeof row.uuid === "string")
    .map((row) => ({
      ...row,
      uuid: `${prefix}${row.uuid as string}`,
      parentUuid: row.parentUuid === null ? null : `${prefix}${row.parentUuid as string}`,
      forkedFrom: { sessionId: parentSessionId, messageUuid: row.uuid },
    }));
}

describe("resolveClaudeCursor", () => {
  const entries = parseClaudeTranscript(`${sourceText}\n{"torn`);
  const child = forkOf(entries, "source", "c-");
  const grandchild = forkOf(child, "child", "g-");

  it.each([
    ["a direct hit", [{ sessionId: "source", entries }], "a1"],
    [
      "one fork hop",
      [
        { sessionId: "child", entries: child },
        { sessionId: "source", entries: [] },
      ],
      "c-a1",
    ],
    [
      "two fork hops",
      [
        { sessionId: "grandchild", entries: grandchild },
        { sessionId: "child", entries: child },
        { sessionId: "source", entries: [] },
      ],
      "g-c-a1",
    ],
  ])("finds %s", (_name, chain, expected) => {
    expect(resolveClaudeCursor({ cursor: "a1", chain })).toBe(expected);
  });

  it.each([
    ["a cursor missing from the session", "missing", [{ sessionId: "source", entries }]],
    [
      "a hop recorded against another parent session",
      "a1",
      [
        { sessionId: "child", entries: child },
        { sessionId: "elsewhere", entries: [] },
      ],
    ],
    [
      "a copy that skips a level",
      "a1",
      [
        { sessionId: "grandchild", entries: grandchild },
        { sessionId: "source", entries: [] },
      ],
    ],
  ])("refuses %s", (_name, cursor, chain) => {
    expect(resolveClaudeCursor({ cursor, chain })).toHaveProperty("refusal");
  });
});

describe("planClaudeCompactedSession", () => {
  const entries = parseClaudeTranscript(sourceText);
  const plan = (input: Partial<Parameters<typeof planClaudeCompactedSession>[0]>) =>
    planClaudeCompactedSession({
      entries,
      liveChain: liveChain(entries),
      cutUuid: "a1",
      headUuid: "a3",
      cutMessageText: "Now build it",
      ...input,
    });

  it("keeps the raw chain after the cut, attachments and tool results included", () => {
    const planned = plan({});
    expect("kept" in planned && planned.kept.map((row) => row.uuid)).toEqual([
      "u2",
      "a2",
      "r2",
      "at2",
      "a3",
    ]);
    expect("liveCount" in planned && planned.liveCount).toBe(4);
  });

  it("accepts a prompt that holds the message with extra context around it", () => {
    expect(plan({ cutMessageText: "build it" })).toHaveProperty("kept");
  });

  it.each([
    ["a text mismatch", { cutMessageText: "Something else" }],
    ["a cut outside the live chain", { cutUuid: "gone" }],
    ["a cut inside a turn", { cutUuid: "a2", cutMessageText: "file" }],
    ["a head before the cut", { headUuid: "u1" }],
  ])("refuses %s", (_name, input) => {
    expect(plan(input)).toHaveProperty("refusal");
  });

  it("refuses a cut from before a compaction boundary", () => {
    // Claude's reader can still list pre-boundary messages; the raw chain stops at the boundary.
    const compacted = entries.map((row) =>
      row.uuid === "a2" ? { ...row, parentUuid: null, logicalParentUuid: "u2" } : row,
    );
    expect(
      planClaudeCompactedSession({
        entries: compacted,
        liveChain: liveChain(entries),
        cutUuid: "a1",
        headUuid: "a3",
        cutMessageText: "Now build it",
      }),
    ).toEqual({
      refusal: "This message is from before an earlier compaction, so it can't be the cut.",
    });
  });
});

describe("buildClaudeCompactedSession", () => {
  const entries = parseClaudeTranscript(sourceText);
  const planned = planClaudeCompactedSession({
    entries,
    liveChain: liveChain(entries),
    cutUuid: "a1",
    headUuid: "a3",
    cutMessageText: "Now build it",
  });
  if (!("kept" in planned)) throw new Error("plan refused");
  const sessionId = claudeForkCompactionSessionId("command:1");
  const built = buildClaudeCompactedSession({
    kept: planned.kept,
    sourceSessionId: "source",
    sessionId,
    summary: "1. Primary Request: plan the feature",
    sourceTranscriptPath: "/projects/repo/source.jsonl",
  });
  const [summary, ...copies] = built.entries;

  it("derives the same ids from the same request", () => {
    expect(claudeForkCompactionSessionId("command:1")).toBe(sessionId);
    expect(sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-/);
    expect(
      buildClaudeCompactedSession({
        kept: planned.kept,
        sourceSessionId: "source",
        sessionId,
        summary: "other",
        sourceTranscriptPath: "/x",
      }).headUuid,
    ).toBe(built.headUuid);
  });

  it("starts with the summary and relinks every copy to it", () => {
    expect(summary).toMatchObject({ parentUuid: null, type: "user", sessionId, cwd: "/repo" });
    expect(copies[0]!.parentUuid).toBe(built.summaryUuid);
    for (const [index, copy] of copies.entries()) {
      expect(copy.sessionId).toBe(sessionId);
      expect(copy.forkedFrom).toEqual({
        sessionId: "source",
        messageUuid: planned.kept[index]!.uuid,
      });
      if (index > 0) expect(copy.parentUuid).toBe(copies[index - 1]!.uuid);
    }
    expect(built.headUuid).toBe(copies.at(-1)!.uuid);
  });

  it("drops stored usage from copied assistant messages only", () => {
    const answer = copies.find((copy) => copy.forkedFrom && copy.type === "assistant");
    expect(answer?.message).not.toHaveProperty("usage");
    expect(planned.kept.find((row) => row.uuid === "a3")?.message).toHaveProperty("usage");
  });

  it("reads back its own summary for an effect retry", () => {
    expect(claudeCompactedSessionSummary(built.entries)).toBe(
      "1. Primary Request: plan the feature",
    );
    expect(claudeCompactedSessionSummary(entries)).toBeUndefined();
  });

  it("verifies against Claude's reading of the new session", () => {
    const check = (chain: ReadonlyArray<ClaudeLiveChainMessage>) =>
      verifyClaudeCompactedSession({
        liveChain: chain,
        summaryUuid: built.summaryUuid,
        headUuid: built.headUuid,
        expectedLength: 1 + planned.liveCount,
      });
    const read = liveChain(built.entries);
    expect(check(read)).toBe(true);
    expect(check(read.slice(0, -1))).toBe(false);
  });
});

describe("extractClaudeSummary", () => {
  it.each([
    ["<analysis>x</analysis>\n<summary>\n Body \n</summary>", "Body"],
    ["no tags", undefined],
    ["<summary>  </summary>", undefined],
  ])("reads %j", (reply, expected) => {
    expect(extractClaudeSummary(reply)).toBe(expected);
  });
});

import type { AgentOptions, SDKAgent } from "@cursor/sdk";

import { loadCursorSdk } from "../sdk.ts";
import { summaryText, type HeadAgent, type Summarizer } from "./compact.ts";
import { inspectAgent, platformFor, refuse } from "./format.ts";

/** Options for resuming the head agent (model, credentials, local settings); cwd and store are the head's. */
export type ResumeOptions = Partial<AgentOptions>;

async function withHead<T>(
  head: HeadAgent,
  options: ResumeOptions,
  use: (agent: SDKAgent) => Promise<T>,
): Promise<T> {
  const agent = await loadCursorSdk().Agent.resume(head.agentId, {
    ...options,
    local: { ...options.local, cwd: head.cwd, store: head.store },
  });
  try {
    return await use(agent);
  } finally {
    await agent[Symbol.asyncDispose]();
  }
}

const extractSummaryBlock = (reply: string) =>
  reply.match(/<summary>([\s\S]*)<\/summary>/)?.[1]?.trim() || undefined;

/**
 * Sends `prompt` to the head agent in normal agent mode and takes the reply's `<summary>` block,
 * asking once more if it has none. No tool guard: the prompt asks for text only.
 */
export function promptSummarizer(prompt: string, options: ResumeOptions = {}): Summarizer {
  return (head) =>
    withHead(head, options, async (agent) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await (await agent.send(prompt, { mode: "agent" })).wait();
        if (result.status !== "finished") {
          throw refuse("summarizer-failed", `the summary run ended ${result.status}`);
        }
        const summary = extractSummaryBlock(result.result ?? "");
        if (summary !== undefined) return summary;
      }
      throw refuse("summary-missing", "the reply had no <summary> block, twice");
    });
}

/** Cursor's own summarizer (`agent.summarize()`), read back from the head's summary message. */
export function nativeSummarizer(options: ResumeOptions = {}): Summarizer {
  return async (head) => {
    await withHead(head, options, async (agent) => {
      const result = await (await agent.summarize()).wait();
      if (result.status !== "finished") {
        throw refuse("summarizer-failed", `summarize ended ${result.status}`);
      }
    });
    const platform = await platformFor(head.store, head.cwd);
    const summary = summaryText(await inspectAgent(head.store, platform, head.agentId));
    if (summary === undefined)
      throw refuse("summary-missing", "no summary message after summarize");
    return summary;
  };
}

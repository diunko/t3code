import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { ArrowRightIcon, CircleAlertIcon, Minimize2Icon } from "lucide-react";
import { use, useState } from "react";

import { useNowSecond } from "../../hooks/useNowSecond";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatElapsedDurationLabel } from "../../timestampFormat";
import { useTranscriptMode } from "../../transcriptModeStore";
import { cn } from "~/lib/utils";
import { Button, InlineButton } from "../ui/button";
import { forkDividerCompactionStatus } from "./forkCompaction.logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { TimelineRowCtx } from "./timelineRowContext";

type ForkCompactionRow = Extract<MessagesTimelineRow, { kind: "fork-compaction" }>;

function RunningElapsed({ startedAt }: { startedAt: string }) {
  const now = useNowSecond();
  return <span className="tabular-nums">{formatElapsedDurationLabel(startedAt, now)}</span>;
}

/** A compacted fork's "Summarized up to here" marker, just before the message it kept. */
export function ForkCompactionMarkerRow({ row }: { row: ForkCompactionRow }) {
  const ctx = use(TimelineRowCtx);
  const transcript = useTranscriptMode(ctx.routeThreadKey);
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const resolve = useAtomCommand(threadEnvironment.resolveForkCompaction);
  const ref = parseScopedThreadKey(ctx.routeThreadKey);
  const failed = row.status === "failed";
  const summaryOpen = expanded ?? transcript;
  return (
    <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-1 py-1">
      <div
        role="separator"
        className={cn(
          "flex items-center gap-3 text-xs",
          failed ? "text-destructive" : "text-muted-foreground",
        )}
      >
        <span className={cn("h-px flex-1", failed ? "bg-destructive/30" : "bg-border/70")} />
        <span className="flex min-w-0 items-center gap-1.5">
          {failed ? (
            <CircleAlertIcon aria-hidden="true" className="size-3 shrink-0" />
          ) : (
            <Minimize2Icon aria-hidden="true" className="size-3 shrink-0" />
          )}
          {row.status === "running" ? (
            <>
              Summarizing… <RunningElapsed startedAt={row.createdAt} />
            </>
          ) : failed ? (
            <span className="min-w-0 truncate">{row.failure ?? "Summarizing failed"}</span>
          ) : row.tokenCounts ? (
            <>
              Summarized up to here {row.tokenCounts.before}
              <ArrowRightIcon aria-hidden="true" className="size-3" />
              {row.tokenCounts.after} tokens
            </>
          ) : (
            "Summarized up to here"
          )}
          {row.summary !== undefined && !failed ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-expanded={summaryOpen}
              onClick={() => setExpanded(!summaryOpen)}
            >
              {summaryOpen ? "Hide summary" : "Show summary"}
            </Button>
          ) : null}
          {failed && ref !== null && ctx.canOperateThread ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() =>
                void resolve({
                  environmentId: ref.environmentId,
                  input: { threadId: ref.threadId, choice: "retry" },
                })
              }
            >
              Retry
            </Button>
          ) : null}
        </span>
        <span className={cn("h-px flex-1", failed ? "bg-destructive/30" : "bg-border/70")} />
      </div>
      {summaryOpen && row.summary !== undefined && !failed ? (
        <>
          <div
            className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg border border-border/70 p-3 text-muted-foreground text-xs"
            data-thread-find-text="true"
          >
            {row.summary}
          </div>
          {row.strategyId === undefined ? null : (
            <div className="text-muted-foreground/70 text-xs">Strategy: {row.strategyId}</div>
          )}
        </>
      ) : null}
    </div>
  );
}

/**
 * The summary's status beside the fork's "Forked from conversation" divider, which stays near
 * the bottom while the marker itself can sit many unloaded turns up.
 */
export function ForkDividerCompaction({ forkThreadId }: { forkThreadId: ThreadId }) {
  const ctx = use(TimelineRowCtx);
  // A divider inherited from an ancestor fork has no transfer in this thread.
  if (ctx.threadRef === null || ctx.threadRef.threadId !== forkThreadId) return null;
  return <ForkDividerCompactionStatus threadRef={ctx.threadRef} />;
}

function ForkDividerCompactionStatus({ threadRef }: { threadRef: ScopedThreadRef }) {
  const ctx = use(TimelineRowCtx);
  const resolve = useAtomCommand(threadEnvironment.resolveForkCompaction);
  const transfer = useAtomValue(environmentThreadDetails.quietThreadAtom(threadRef), (thread) =>
    thread?.projection.contextTransfers.findLast(
      (candidate) =>
        candidate.type === "fork" &&
        candidate.targetThreadId === threadRef.threadId &&
        candidate.compaction !== undefined,
    ),
  );
  const compaction = transfer?.compaction;
  if (transfer === undefined || compaction === undefined) return null;
  const status = forkDividerCompactionStatus(compaction);
  const onReveal = ctx.onRevealMessage;
  return (
    <span
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-1.5",
        status.kind === "failed" && "text-destructive",
      )}
    >
      <span aria-hidden="true">·</span>
      {status.kind === "running" ? (
        <span>
          Summarizing… <RunningElapsed startedAt={DateTime.formatIso(transfer.updatedAt)} />
        </span>
      ) : status.kind === "failed" ? (
        <>
          <span>Summary failed</span>
          {ctx.canOperateThread ? (
            <>
              <span aria-hidden="true">·</span>
              <InlineButton
                tone="destructive"
                onClick={() =>
                  void resolve({
                    environmentId: threadRef.environmentId,
                    input: { threadId: threadRef.threadId, choice: "retry" },
                  })
                }
              >
                Retry
              </InlineButton>
            </>
          ) : null}
        </>
      ) : (
        <>
          <span>{status.label}</span>
          {status.tokens === null ? null : (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{status.tokens}</span>
            </>
          )}
          {onReveal === undefined ? null : (
            <>
              <span aria-hidden="true">·</span>
              <InlineButton
                tone="muted"
                aria-label="Show where the conversation was summarized"
                onClick={() => onReveal(compaction.cutMessageId)}
              >
                Show
              </InlineButton>
            </>
          )}
        </>
      )}
    </span>
  );
}

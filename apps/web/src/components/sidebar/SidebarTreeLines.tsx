import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import type { SidebarThreadSummary } from "../../types";

// Rows reach the sidebar's edges, through the list's inset, and titles start after the mark column.
const LINE_ITEM_CLASS_NAME =
  "-mx-(--sidebar-content-inset) list-none font-mono text-(length:--threads-tree-font-size) leading-(--threads-tree-line-height) [content-visibility:auto] [contain-intrinsic-size:auto_var(--threads-tree-line-height)]";
const LINE_CLASS_NAME =
  "block h-(--threads-tree-line-height) w-full cursor-pointer truncate pe-2 text-start text-(--threads-tree-quiet) outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function lineIndent(depth: number) {
  return { paddingInlineStart: `calc(8px + 18px + ${depth} * var(--threads-tree-indent))` };
}

/** The name of a parent whose own row is elsewhere; it opens the thread and does nothing else. */
export const SidebarTreeContextLine = memo(function SidebarTreeContextLine(props: {
  id: string;
  thread: SidebarThreadSummary;
  depth: number;
  navigationParent: string | undefined;
  onOpen: (threadRef: ScopedThreadRef) => void;
}) {
  const { thread, onOpen } = props;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  return (
    <li className={LINE_ITEM_CLASS_NAME}>
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(threadRef)}
        data-sidebar-row={props.id}
        data-sidebar-parent={props.navigationParent}
        data-testid="sidebar-tree-context"
        dir={textDirection(thread.title)}
        className={LINE_CLASS_NAME}
        style={lineIndent(props.depth)}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onOpen(threadRef);
        }}
      >
        {thread.title}
      </Link>
    </li>
  );
});

/** Loads the rest of a parent's settled agents. */
export function SidebarTreeMoreLine(props: {
  id: string;
  depth: number;
  count: number;
  navigationParent: string;
  /** Its read while it is expanded and not all here. */
  state: "pending" | "failed" | undefined;
  onShow: () => void;
}) {
  return (
    <li className={LINE_ITEM_CLASS_NAME}>
      <button
        type="button"
        data-sidebar-row={props.id}
        data-sidebar-parent={props.navigationParent}
        data-testid="sidebar-tree-more"
        disabled={props.state === "pending"}
        className={cn(LINE_CLASS_NAME, "disabled:cursor-default")}
        style={lineIndent(props.depth)}
        onClick={props.onShow}
      >
        {props.state === "pending"
          ? "Loading"
          : props.state === "failed"
            ? "Could not load. Retry"
            : `${props.count} more`}
      </button>
    </li>
  );
}

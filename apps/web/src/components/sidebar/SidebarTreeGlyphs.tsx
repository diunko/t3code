import type { ReactNode } from "react";

import type { SidebarTreeKind, SidebarTreeMark } from "../Sidebar.tree";

function MarkSvg(props: { strokeWidth: number; children: ReactNode }) {
  return (
    <svg
      aria-hidden
      width="13"
      height="13"
      viewBox="0 0 13 13"
      fill="none"
      stroke="currentColor"
      strokeWidth={props.strokeWidth}
      className="shrink-0"
    >
      {props.children}
    </svg>
  );
}

const MARK_CLASS_NAME: Record<SidebarTreeMark, string> = {
  question: "text-(--threads-tree-question)",
  approval: "text-(--threads-tree-approval)",
  failed: "text-(--threads-tree-failed)",
  fresh: "text-(--threads-tree-fresh)",
  woke: "text-(--threads-tree-woke)",
  working: "text-(--threads-tree-working)",
  waiting: "text-(--threads-tree-quiet)",
  idle: "text-(--threads-tree-quiet)",
};

const MARK_GLYPH: Record<SidebarTreeMark, ReactNode> = {
  question: "?",
  approval: "?",
  failed: "!",
  fresh: (
    <MarkSvg strokeWidth={1.05}>
      <path d="M6.5 3.4v6.2M3.82 4.95l5.36 3.1M9.18 4.95l-5.36 3.1" />
    </MarkSvg>
  ),
  woke: (
    <MarkSvg strokeWidth={1.5}>
      <path
        d="M3.2 4.6A4 4 0 1 1 2.6 7.4M3 2v2.8h2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </MarkSvg>
  ),
  working: (
    <MarkSvg strokeWidth={0}>
      <circle cx="6.5" cy="6.5" r="4" fill="currentColor" stroke="none" />
    </MarkSvg>
  ),
  waiting: (
    <MarkSvg strokeWidth={1.5}>
      <circle cx="6.5" cy="6.5" r="3.4" />
    </MarkSvg>
  ),
  idle: (
    <MarkSvg strokeWidth={1.4}>
      <path d="M3.5 6.5h6" strokeLinecap="round" />
    </MarkSvg>
  ),
};

/** The 18px column before a title. Decorative: the row's label and tooltip name the status. */
export function SidebarTreeMarkGlyph(props: { mark: SidebarTreeMark }) {
  return (
    <span
      aria-hidden
      className={`flex w-4.5 shrink-0 items-center justify-center text-(length:--threads-tree-mark-size) font-bold ${MARK_CLASS_NAME[props.mark]}`}
    >
      {MARK_GLYPH[props.mark]}
    </span>
  );
}

export const SIDEBAR_TREE_KIND_LABEL: Record<SidebarTreeKind, string> = {
  fork: "Fork",
  subagent: "Subagent",
  "side-chat": "Side chat",
};

const KIND_GLYPH: Record<SidebarTreeKind, ReactNode> = {
  fork: (
    <svg
      width="11"
      height="11"
      viewBox="0 0 11 11"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.1"
    >
      <circle cx="3" cy="2.2" r="1.2" />
      <circle cx="8" cy="2.2" r="1.2" />
      <circle cx="5.5" cy="8.8" r="1.2" />
      <path d="M3 3.4v.8c0 1 .7 1.4 1.4 1.4h2.2C7.3 5.6 8 5.2 8 4.2v-.8M5.5 5.6v2" />
    </svg>
  ),
  subagent: (
    <svg width="7" height="7" viewBox="0 0 6 6" fill="none" stroke="currentColor" strokeWidth=".9">
      <path d="M3 .4 5.6 3 3 5.6.4 3Z" />
    </svg>
  ),
  "side-chat": (
    <svg
      width="11"
      height="11"
      viewBox="0 0 11 11"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.1"
      strokeLinejoin="round"
    >
      <path d="M1.7 2.2h7.6v5H5.4L3.4 9V7.2H1.7Z" />
    </svg>
  ),
};

/** Decorative: the row's accessible label names the kind. */
export function SidebarTreeKindGlyph(props: { kind: SidebarTreeKind | null }) {
  return (
    <span
      aria-hidden
      className="flex w-4 shrink-0 items-center justify-center text-(--threads-tree-quiet) opacity-65"
    >
      {props.kind === null ? null : KIND_GLYPH[props.kind]}
    </span>
  );
}

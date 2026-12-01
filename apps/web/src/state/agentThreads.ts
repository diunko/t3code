import { useAtomValue } from "@effect/atom-react";
import {
  parseScopedThreadKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useEffect } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { agentThreads, environmentThreadShells, threadFamilies } from "./threads";

const NO_THREADS_ATOM = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]).pipe(
  Atom.withLabel("web-no-unlisted-threads"),
);

/** Finished agents and what they hang on, which no list shows; empty while `enabled` is false. */
export function useUnlistedThreadShells(enabled: boolean): ReadonlyArray<EnvironmentThreadShell> {
  return useAtomValue(enabled ? environmentThreadShells.unlistedThreadShellsAtom : NO_THREADS_ATOM);
}

/** Keeps the open finished agents of these environments among the unlisted threads. */
export function useOpenAgentThreads(environmentIds: ReadonlyArray<EnvironmentId>): void {
  const key = JSON.stringify(environmentIds);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts the open agents' rows into the thread family registry while shown
  useEffect(() => {
    const releases = (JSON.parse(key) as ReadonlyArray<EnvironmentId>).map((environmentId) =>
      threadFamilies.mountUnlistedRows(
        appAtomRegistry,
        environmentId,
        "agents:open",
        agentThreads.readsAtom(environmentId, null),
      ),
    );
    return () => {
      for (const release of releases) release();
    };
  }, [key]);
}

const expandedParentReadsAtom = Atom.family((key: string) => {
  const refs = (JSON.parse(key) as ReadonlyArray<string>).flatMap((parentKey) => {
    const ref = parseScopedThreadKey(parentKey);
    return ref === null ? [] : [ref];
  });
  return Atom.make(
    (get): ReadonlyMap<string, "pending" | "failed" | "settled"> =>
      new Map(
        refs.map((ref) => [
          scopedThreadKey(ref),
          threadFamilyRead(get(threadFamilies.familyAtom(ref.environmentId, ref.threadId))),
        ]),
      ),
  ).pipe(Atom.withLabel(`web-expanded-agent-parents:${key}`));
});

/**
 * Keeps the newest settled agents under the named and every unsettled thread among the unlisted
 * threads, and the whole family of each parent in `expandedParents`. Returns how many settled
 * agents each parent has, and how each expanded parent's read stands.
 */
export function useSettledAgentThreads(input: {
  /** Empty while Settled is collapsed, so nothing is read. */
  readonly scopes: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly settledUnder: ReadonlyArray<ThreadId>;
  }>;
  readonly expandedParents: ReadonlySet<string>;
}) {
  const scopesKey = JSON.stringify(input.scopes);
  const expandedKey = JSON.stringify([...input.expandedParents].sort());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts the settled agents' rows into the thread family registry while shown
  useEffect(() => {
    const releases = (JSON.parse(scopesKey) as typeof input.scopes).map(
      ({ environmentId, settledUnder }) =>
        threadFamilies.mountUnlistedRows(
          appAtomRegistry,
          environmentId,
          "agents:settled",
          agentThreads.readsAtom(environmentId, settledUnder),
        ),
    );
    return () => {
      for (const release of releases) release();
    };
  }, [scopesKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts the families of parents whose settled agents are all shown
  useEffect(() => {
    const releases = (JSON.parse(expandedKey) as ReadonlyArray<string>).flatMap((parentKey) => {
      const ref = parseScopedThreadKey(parentKey);
      return ref === null
        ? []
        : [threadFamilies.mountUnlisted(appAtomRegistry, ref.environmentId, ref.threadId)];
    });
    return () => {
      for (const release of releases) release();
    };
  }, [expandedKey]);

  const expandedReads = useAtomValue(expandedParentReadsAtom(expandedKey));
  const countsByEnvironment = useAtomValue(agentThreads.settledCountsAtom(input.scopes));
  const counts = new Map<string, number>();
  for (const [environmentId, byParent] of countsByEnvironment) {
    for (const [threadId, count] of byParent) {
      const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
      // A read family is all there is to show, whatever was counted before it.
      if (expandedReads.get(key) !== "settled") counts.set(key, count);
    }
  }
  return {
    counts,
    expandedReads,
    retry: (ref: ScopedThreadRef) =>
      threadFamilies.refresh(appAtomRegistry, ref.environmentId, ref.threadId),
  };
}

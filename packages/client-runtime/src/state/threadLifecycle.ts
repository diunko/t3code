import type {
  EnvironmentId,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";

import type { AtomCommand } from "./runtime.ts";

interface PendingThreadUpdate {
  readonly threadIds: ReadonlyArray<ThreadId>;
  readonly apply: (thread: OrchestrationV2ThreadShell) => OrchestrationV2ThreadShell;
  sequence?: number;
}

export function createOptimisticThreadLifecycle(
  sourceSnapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>,
) {
  const pendingAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<PendingThreadUpdate>>([]).pipe(Atom.keepAlive),
  );
  function withPending(
    threads: ReadonlyArray<OrchestrationV2ThreadShell>,
    pending: ReadonlyArray<PendingThreadUpdate>,
    snapshotSequence: number,
  ): ReadonlyArray<OrchestrationV2ThreadShell> {
    const byThread = new Map<ThreadId, PendingThreadUpdate[]>();
    for (const update of pending) {
      if (update.sequence !== undefined && update.sequence <= snapshotSequence) continue;
      for (const threadId of update.threadIds) {
        const updates = byThread.get(threadId) ?? [];
        updates.push(update);
        byThread.set(threadId, updates);
      }
    }
    if (!threads.some((thread) => byThread.has(thread.id))) return threads;
    return threads.map((thread) =>
      (byThread.get(thread.id) ?? []).reduce((current, update) => update.apply(current), thread),
    );
  }

  const snapshotAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const snapshot = get(sourceSnapshotAtom(environmentId));
      const pending = get(pendingAtom(environmentId));
      if (snapshot === null || pending.length === 0) return snapshot;
      const threads = withPending(snapshot.threads, pending, snapshot.snapshotSequence);
      return threads === snapshot.threads ? snapshot : { ...snapshot, threads };
    }),
  );

  const withPendingAtom = (
    threadsAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<ReadonlyArray<OrchestrationV2ThreadShell>>,
  ) =>
    Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) => {
        const threads = get(threadsAtom(environmentId));
        const pending = get(pendingAtom(environmentId));
        if (threads.length === 0 || pending.length === 0) return threads;
        const sequence = get(sourceSnapshotAtom(environmentId))?.snapshotSequence ?? 0;
        return withPending(threads, pending, sequence);
      }),
    );

  function wrap<Input extends { readonly threadId: ThreadId }, E>(
    command: AtomCommand<
      { readonly environmentId: EnvironmentId; readonly input: Input },
      { readonly sequence: number },
      E
    >,
    apply: (
      thread: OrchestrationV2ThreadShell,
      input: Input,
      now: DateTime.Utc,
      accepted: boolean,
    ) => OrchestrationV2ThreadShell,
    threadIdsOf: (input: Input) => ReadonlyArray<ThreadId> = (input) => [input.threadId],
  ): typeof command {
    return {
      label: command.label,
      run: async (registry, target) => {
        const now = DateTime.nowUnsafe();
        const pending = pendingAtom(target.environmentId);
        const source = sourceSnapshotAtom(target.environmentId);
        const update: PendingThreadUpdate = {
          threadIds: threadIdsOf(target.input),
          apply: (thread) => apply(thread, target.input, now, update.sequence !== undefined),
        };
        const remove = () =>
          registry.update(pending, (current) => current.filter((item) => item !== update));
        registry.update(pending, (current) => [...current, update]);
        let confirmed = false;
        try {
          const result = await command.run(registry, target);
          if (result._tag === "Success") {
            update.sequence = result.value.sequence;
            registry.update(pending, (current) => [...current]);
            const reconcile = (snapshot: OrchestrationV2ShellSnapshot | null) => {
              if (snapshot === null || snapshot.snapshotSequence >= result.value.sequence) {
                remove();
                unsubscribe();
              }
            };
            const unsubscribe = registry.subscribe(source, reconcile);
            reconcile(registry.get(source));
            confirmed = true;
          }
          return result;
        } finally {
          if (!confirmed) remove();
        }
      },
    };
  }

  return { snapshotAtom, withPendingAtom, wrap };
}

import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  countRunningSessions,
  deriveSessionGroups,
  sessionLoadsDetail,
  sessionStatusOf,
  worktreeSizeBatches,
  type SessionGroup,
  type SessionRow,
  type SessionThreadDetail,
  type WorktreeSizeBatch,
} from "@t3tools/client-runtime/state/session-list";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useContext } from "react";

import { environmentPresentations, environmentSummaries } from "./presentation";
import { environmentProjects } from "./projects";
import { serverEnvironment } from "./server";
import { environmentSession, sessionHasScope } from "./session";
import { environmentShell } from "./shell";
import { environmentThreadShells, environmentThreadStateAtom } from "./threads";

const listedThreadsAtom = Atom.make((get) => {
  const listed = get(environmentThreadShells.threadShellsAtom).filter(
    (thread) => sessionStatusOf(thread) !== null,
  );
  const previous = Option.getOrUndefined(get.self<ReadonlyArray<EnvironmentThreadShell>>());
  return previous !== undefined && arrayElementsEqual(previous, listed) ? previous : listed;
}).pipe(Atom.withLabel("web-session-list-threads"));

const isReachable = (get: Atom.AtomContext, environmentId: EnvironmentId) =>
  get(environmentPresentations.connectionPhaseAtom(environmentId)) === "connected" &&
  get(environmentShell.statusAtom(environmentId)) === "live";

const runningSessionCountAtom = Atom.make((get) => {
  const threads = get(listedThreadsAtom);
  return countRunningSessions(
    get(environmentSummaries.identitiesAtom).map(({ environmentId }) => ({
      reachable: isReachable(get, environmentId),
      threads: threads.filter((thread) => thread.environmentId === environmentId),
    })),
  );
}).pipe(Atom.withLabel("web-running-session-count"));

// Detail atoms are shared: on desktop the running-thread keep-alive already holds working rows'
// streams. Idle and waiting rows add one subscription each, only while this view is mounted.
const sessionGroupsAtom = Atom.make((get) => {
  const threads = get(listedThreadsAtom);
  const projects = get(environmentProjects.projectsAtom);
  return deriveSessionGroups(
    get(environmentSummaries.identitiesAtom).map(({ environmentId, label }) => {
      const environmentThreads = threads.filter((thread) => thread.environmentId === environmentId);
      const details = new Map<ThreadId, SessionThreadDetail>();
      for (const thread of environmentThreads) {
        const status = sessionStatusOf(thread);
        if (status === null || !sessionLoadsDetail(status)) continue;
        const state = get(environmentThreadStateAtom(environmentId, thread.id));
        if (!AsyncResult.isSuccess(state)) continue;
        const detail = Option.getOrUndefined(state.value.data);
        if (detail !== undefined) details.set(thread.id, detail);
      }
      return {
        environmentId,
        label,
        reachable: isReachable(get, environmentId),
        projects: projects.filter((project) => project.environmentId === environmentId),
        threads: environmentThreads,
        details,
        canStop: sessionHasScope(
          get(environmentSession.sessionStateAtom(environmentId)),
          AuthOrchestrationOperateScope,
        ),
      };
    }),
    Option.getOrUndefined(get.self<ReadonlyArray<SessionGroup>>()),
  );
}).pipe(Atom.withLabel("web-session-groups"));

export function useRunningSessionCount() {
  return useAtomValue(runningSessionCountAtom);
}

export function useSessionGroups() {
  return useAtomValue(sessionGroupsAtom);
}

const worktreeSizeBatchesAtom = Atom.make((get) => {
  const batches = worktreeSizeBatches(get(listedThreadsAtom));
  const previous = Option.getOrUndefined(get.self<ReadonlyArray<WorktreeSizeBatch>>());
  return previous !== undefined && sameBatches(previous, batches) ? previous : batches;
}).pipe(Atom.withLabel("web-session-worktree-size-batches"));

function sameBatches(
  left: ReadonlyArray<WorktreeSizeBatch>,
  right: ReadonlyArray<WorktreeSizeBatch>,
) {
  return (
    left.length === right.length &&
    left.every(
      (batch, index) =>
        batch.environmentId === right[index]?.environmentId &&
        arrayElementsEqual(batch.threadIds, right[index].threadIds),
    )
  );
}

const worktreeSizeQuery = (batch: WorktreeSizeBatch) =>
  serverEnvironment.threadWorktreeSizes({
    environmentId: batch.environmentId,
    input: { threadIds: batch.threadIds },
  });

type WorktreeSizes = ReadonlyMap<ThreadId, number | null>;

// One request per environment. The answer is dropped once the view closes, so opening it
// re-measures; while it stays open a changed row set keeps showing the last sizes meanwhile.
const worktreeSizesAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const results = get(worktreeSizeBatchesAtom)
      .filter((batch) => batch.environmentId === environmentId)
      .map((batch) => get(worktreeSizeQuery(batch)));
    const combined = AsyncResult.map(
      AsyncResult.all(results),
      (answers): WorktreeSizes =>
        new Map(answers.flat().map((size) => [size.threadId, size.bytes] as const)),
    );
    if (!AsyncResult.isInitial(combined)) return combined;
    const previous = Option.flatMap(
      get.self<AsyncResult.AsyncResult<WorktreeSizes, unknown>>(),
      AsyncResult.value,
    );
    return Option.isSome(previous)
      ? AsyncResult.success(previous.value, { waiting: true })
      : combined;
  }).pipe(Atom.withLabel(`web-session-worktree-sizes:${environmentId}`)),
);

/** A worktree row's bytes on disk; a success of `null` means the walk could not finish. */
export function useSessionDiskSize(
  row: SessionRow,
): AsyncResult.AsyncResult<number | null, unknown> {
  const sizes = useAtomValue(worktreeSizesAtom(row.environmentId));
  if (AsyncResult.isInitial(sizes)) return AsyncResult.initial(true);
  if (AsyncResult.isFailure(sizes)) return AsyncResult.failure(sizes.cause);
  const bytes = sizes.value.get(row.threadId);
  if (bytes !== undefined) return AsyncResult.success(bytes);
  return sizes.waiting ? AsyncResult.initial(true) : AsyncResult.success(null);
}

export function useRefreshSessionDiskSizes() {
  const registry = useContext(RegistryContext);
  return () => {
    for (const batch of registry.get(worktreeSizeBatchesAtom)) {
      registry.refresh(worktreeSizeQuery(batch));
    }
  };
}

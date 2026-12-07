import {
  THREAD_WORKTREE_SIZES_MAX_THREADS,
  type EnvironmentId,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadProjection,
  type ProviderInstanceId,
  type RunAttemptId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

import {
  deriveLatestContextWindowSnapshot,
  latestProviderTurnTokenUsage,
  type ContextWindowSnapshot,
} from "./contextWindow.ts";
import { arrayElementsEqual } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { reuseUnchanged } from "./serverConfigProjection.ts";

export type SessionStatus = "approval" | "input" | "working" | "error" | "idle";

export type SessionThreadDetail = Pick<
  OrchestrationV2ThreadProjection,
  | "thread"
  | "attempts"
  | "providerSessions"
  | "providerThreads"
  | "providerTurns"
  | "contextTransfers"
  | "visibleTurnItems"
>;

export interface SessionListEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** False while the client can't reach the environment; its rows are then last-known. */
  readonly reachable: boolean;
  readonly projects: ReadonlyArray<Pick<OrchestrationProjectShell, "id" | "title">>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** Detail for rows that load it, keyed by thread id; absent while it loads. */
  readonly details: ReadonlyMap<ThreadId, SessionThreadDetail>;
  /** Whether this client may stop sessions there; the server still checks. */
  readonly canStop: boolean;
}

export interface SessionUsage {
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly latestRunTokens: {
    readonly inputTokens: number;
    readonly outputTokens: number;
  } | null;
}

export interface SessionRow {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectTitle: string | null;
  readonly title: string;
  readonly worktreePath: string | null;
  readonly providerInstanceId: ProviderInstanceId;
  readonly model: string;
  readonly status: SessionStatus;
  readonly lastActivityAt: string;
  /** Null until the thread's detail has loaded, and always for rows that don't load it. */
  readonly usage: SessionUsage | null;
  /** False while the client can't reach the environment; the row is then last-known. */
  readonly reachable: boolean;
  /** Whether this client may stop the thread's live provider session. */
  readonly canStop: boolean;
}

export interface SessionGroup {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly reachable: boolean;
  readonly rows: ReadonlyArray<SessionRow>;
}

const WORKING_RUNTIME_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

/** The status a thread is listed with, or null when the sessions view leaves it out. */
export function sessionStatusOf(thread: EnvironmentThreadShell): SessionStatus | null {
  if (thread.archivedAt !== null) return null;
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") {
    return "approval";
  }
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") {
    return "input";
  }
  const runtimeStatus = thread.runtime?.status;
  if (runtimeStatus !== undefined && WORKING_RUNTIME_STATUSES.has(runtimeStatus)) return "working";
  if (runtimeStatus === "idle" && backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks)) {
    return "working";
  }
  if (runtimeStatus === "failed") return "error";
  // A session between turns still holds its provider runtime until it is stopped.
  if (thread.providerSessionLive === true) return "idle";
  return null;
}

/**
 * Rows that hold a provider session load thread detail for their context fill. Failed threads
 * stay listed until someone acts on them, and their context is no longer in use.
 */
export const sessionLoadsDetail = (status: SessionStatus) => status !== "error";

/**
 * The badge count: working sessions only, so a failed thread can't hold the badge forever.
 * An unreachable environment's rows are last-known, so they don't count.
 */
export function countRunningSessions(
  environments: ReadonlyArray<Pick<SessionListEnvironment, "reachable" | "threads">>,
): number {
  let count = 0;
  for (const environment of environments) {
    if (!environment.reachable) continue;
    for (const thread of environment.threads) {
      if (sessionStatusOf(thread) === "working") count += 1;
    }
  }
  return count;
}

// Reads the same snapshot the chat view's context meter shows.
function contextWindowOf(detail: SessionThreadDetail): ContextWindowSnapshot | null {
  const providerThread = detail.providerThreads.find(
    (candidate) => candidate.id === detail.thread.activeProviderThreadId,
  );
  return deriveLatestContextWindowSnapshot(
    detail.visibleTurnItems,
    latestProviderTurnTokenUsage(detail.providerTurns, detail, providerThread),
    providerThread,
  );
}

function latestRunTokensOf(
  detail: SessionThreadDetail,
  latestRunId: RunId | null,
): SessionUsage["latestRunTokens"] {
  if (latestRunId === null) return null;
  const attemptIds = new Set<RunAttemptId>(
    detail.attempts.flatMap((attempt) => (attempt.runId === latestRunId ? [attempt.id] : [])),
  );
  let tokens: { inputTokens: number; outputTokens: number } | null = null;
  for (const turn of detail.providerTurns) {
    const usage = turn.turnTokenUsage;
    if (usage === undefined || turn.runAttemptId === null || !attemptIds.has(turn.runAttemptId)) {
      continue;
    }
    tokens ??= { inputTokens: 0, outputTokens: 0 };
    tokens.inputTokens += usage.inputTokens ?? 0;
    tokens.outputTokens += usage.outputTokens ?? 0;
  }
  return tokens;
}

// Stopping detaches every session; one already stopped or crashed has nothing left to detach.
// A thread waiting on approval or input holds its session open for the answer.
function hasLiveProviderSession(
  thread: EnvironmentThreadShell,
  status: SessionStatus,
  detail: SessionThreadDetail | undefined,
): boolean {
  if (status === "approval" || status === "input" || thread.providerSessionLive === true) {
    return true;
  }
  return (
    detail?.providerSessions.some(
      (session) => session.status !== "stopped" && session.status !== "error",
    ) ?? false
  );
}

function usageOf(
  thread: EnvironmentThreadShell,
  detail: SessionThreadDetail | undefined,
): SessionUsage | null {
  if (detail === undefined) return null;
  return {
    contextWindow: contextWindowOf(detail),
    latestRunTokens: latestRunTokensOf(detail, thread.latestRun?.runId ?? null),
  };
}

const rowKey = (row: Pick<SessionRow, "environmentId" | "threadId">) =>
  `${row.environmentId}:${row.threadId}`;

/** Pass the previous result so unchanged rows and groups keep their identity and skip re-rendering. */
export function deriveSessionGroups(
  environments: ReadonlyArray<SessionListEnvironment>,
  previous: ReadonlyArray<SessionGroup> = [],
): ReadonlyArray<SessionGroup> {
  const previousGroups = new Map(previous.map((group) => [group.environmentId, group] as const));
  const previousRows = new Map(
    previous.flatMap((group) => group.rows.map((row) => [rowKey(row), row] as const)),
  );
  const groups: SessionGroup[] = [];
  for (const environment of environments) {
    const projectTitles = new Map(
      environment.projects.map((project) => [project.id, project.title] as const),
    );
    const rows: SessionRow[] = [];
    for (const thread of environment.threads) {
      const status = sessionStatusOf(thread);
      if (status === null) continue;
      const detail = environment.details.get(thread.id);
      const row: SessionRow = {
        environmentId: environment.environmentId,
        threadId: thread.id,
        projectTitle: projectTitles.get(thread.projectId) ?? null,
        title: thread.title,
        worktreePath: thread.worktreePath,
        providerInstanceId: thread.providerInstanceId,
        model: thread.modelSelection.model,
        status,
        lastActivityAt: thread.updatedAt,
        usage: usageOf(thread, detail),
        reachable: environment.reachable,
        canStop:
          environment.reachable &&
          environment.canStop &&
          hasLiveProviderSession(thread, status, detail),
      };
      rows.push(reuseUnchanged(previousRows.get(rowKey(row)), row));
    }
    if (rows.length === 0) continue;
    rows.sort((left, right) => right.lastActivityAt.localeCompare(left.lastActivityAt));
    const before = previousGroups.get(environment.environmentId);
    groups.push(
      before !== undefined &&
        before.label === environment.label &&
        before.reachable === environment.reachable &&
        arrayElementsEqual(before.rows, rows)
        ? before
        : {
            environmentId: environment.environmentId,
            label: environment.label,
            reachable: environment.reachable,
            rows,
          },
    );
  }
  return arrayElementsEqual(previous, groups) ? previous : groups;
}

export interface WorktreeSizeBatch {
  readonly environmentId: EnvironmentId;
  readonly threadIds: ReadonlyArray<ThreadId>;
}

/** One size request per environment for its listed worktree threads, split at the request limit. */
export function worktreeSizeBatches(
  threads: ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId" | "id" | "worktreePath">>,
): ReadonlyArray<WorktreeSizeBatch> {
  const byEnvironment = new Map<EnvironmentId, ThreadId[]>();
  for (const thread of threads) {
    if (thread.worktreePath === null) continue;
    const threadIds = byEnvironment.get(thread.environmentId) ?? [];
    threadIds.push(thread.id);
    byEnvironment.set(thread.environmentId, threadIds);
  }
  const batches: WorktreeSizeBatch[] = [];
  for (const [environmentId, threadIds] of byEnvironment) {
    // Sorted so the request, and the cached answer keyed on it, don't change with list order.
    threadIds.sort();
    for (let start = 0; start < threadIds.length; start += THREAD_WORKTREE_SIZES_MAX_THREADS) {
      batches.push({
        environmentId,
        threadIds: threadIds.slice(start, start + THREAD_WORKTREE_SIZES_MAX_THREADS),
      });
    }
  }
  return batches;
}

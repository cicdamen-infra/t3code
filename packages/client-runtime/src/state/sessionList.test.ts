import {
  EnvironmentId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { presentThreadShell, type EnvironmentThreadShell } from "./models.ts";
import { v2Now, v2Project, v2Projection, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  countRunningSessions,
  deriveSessionGroups,
  sessionLoadsDetail,
  worktreeSizeBatches,
  type SessionListEnvironment,
  type SessionThreadDetail,
} from "./sessionList.ts";

const local = EnvironmentId.make("environment-local");
const remote = EnvironmentId.make("environment-remote");
const earlier = DateTime.makeUnsafe("2026-06-20T00:01:00.000Z");
const later = DateTime.makeUnsafe("2026-06-20T00:05:00.000Z");

function shell(
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
  environmentId = local,
) {
  return presentThreadShell(environmentId, {
    ...v2ThreadShell,
    id: ThreadId.make(id),
    title: id,
    latestRunId: RunId.make(`${id}-run`),
    ...overrides,
  });
}

function detailWithSession(status: "ready" | "running" | "stopped" | "error" | null) {
  return {
    ...v2Projection,
    providerSessions:
      status === null ? [] : [{ id: ProviderSessionId.make("provider-session"), status }],
  } as unknown as SessionThreadDetail;
}

/** Every thread in `threads` has a provider session it can detach. */
function liveSessions(threads: ReadonlyArray<EnvironmentThreadShell>) {
  return new Map(threads.map((thread) => [thread.id, detailWithSession("ready")] as const));
}

function environment(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  overrides: Partial<SessionListEnvironment> = {},
): SessionListEnvironment {
  return {
    environmentId: local,
    label: "This Mac",
    reachable: true,
    projects: [v2Project],
    threads,
    details: new Map(),
    canStop: true,
    ...overrides,
  };
}

describe("deriveSessionGroups", () => {
  it("lists threads that are working, waiting on the user or in error", () => {
    const groups = deriveSessionGroups([
      environment([
        shell("working", { status: "running", activeRunId: RunId.make("working-run") }),
        shell("approval", {
          status: "running",
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("approval-request"),
            kind: "command",
            createdAt: v2Now,
          },
        }),
        shell("input", {
          status: "running",
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("input-request"),
            kind: "user_input",
            createdAt: v2Now,
          },
        }),
        shell("failed", { status: "failed" }),
        shell("idle", { status: "idle" }),
        shell("completed", { status: "completed" }),
        shell("never-ran", { latestRunId: null }),
        shell("archived", { status: "running", archivedAt: v2Now }),
      ]),
    ]);

    expect(groups.flatMap((group) => group.rows.map((row) => [row.title, row.status]))).toEqual([
      ["working", "working"],
      ["approval", "approval"],
      ["input", "input"],
      ["failed", "error"],
    ]);
  });

  it("counts background work that holds the run as working", () => {
    const [group] = deriveSessionGroups([
      environment([
        shell("background", {
          status: "idle",
          pendingBackgroundTasks: [{ kind: "subagent", taskId: "task-1" }],
        }),
        shell("dev-server", {
          status: "idle",
          pendingBackgroundTasks: [{ kind: "command", taskId: "task-2" }],
        }),
      ]),
    ]);

    expect(group?.rows.map((row) => [row.title, row.status])).toEqual([["background", "working"]]);
  });

  it("groups rows by environment with their project, worktree, provider and model", () => {
    const groups = deriveSessionGroups([
      environment([
        shell("main-checkout", { status: "running", updatedAt: earlier }),
        shell("in-worktree", {
          status: "running",
          worktreePath: "/workspace/.t3/worktrees/feature",
          updatedAt: later,
        }),
      ]),
      environment([], { environmentId: EnvironmentId.make("quiet"), label: "Quiet box" }),
      environment(
        [
          shell(
            "remote",
            {
              status: "failed",
              modelSelection: { instanceId: v2ThreadShell.providerInstanceId, model: "gpt-5.5" },
            },
            remote,
          ),
        ],
        { environmentId: remote, label: "Build server", projects: [] },
      ),
    ]);

    expect(
      groups.map((group) => ({
        environmentId: group.environmentId,
        label: group.label,
        rows: group.rows.map((row) => ({
          environmentId: row.environmentId,
          title: row.title,
          projectTitle: row.projectTitle,
          worktreePath: row.worktreePath,
          providerInstanceId: row.providerInstanceId,
          model: row.model,
          lastActivityAt: row.lastActivityAt,
        })),
      })),
    ).toEqual([
      {
        environmentId: local,
        label: "This Mac",
        rows: [
          {
            environmentId: local,
            title: "in-worktree",
            projectTitle: "Project",
            worktreePath: "/workspace/.t3/worktrees/feature",
            providerInstanceId: "codex",
            model: "gpt-5.4",
            lastActivityAt: "2026-06-20T00:05:00.000Z",
          },
          {
            environmentId: local,
            title: "main-checkout",
            projectTitle: "Project",
            worktreePath: null,
            providerInstanceId: "codex",
            model: "gpt-5.4",
            lastActivityAt: "2026-06-20T00:01:00.000Z",
          },
        ],
      },
      {
        environmentId: remote,
        label: "Build server",
        rows: [
          {
            environmentId: remote,
            title: "remote",
            projectTitle: null,
            worktreePath: null,
            providerInstanceId: "codex",
            model: "gpt-5.5",
            lastActivityAt: "2026-06-20T00:00:00.000Z",
          },
        ],
      },
    ]);
  });

  it("offers stop only in environments that grant it", () => {
    const operable = [shell("operable", { status: "running" })];
    const readOnly = [shell("read-only", { status: "running" }, remote)];
    const groups = deriveSessionGroups([
      environment(operable, { details: liveSessions(operable) }),
      environment(readOnly, {
        environmentId: remote,
        label: "Shared box",
        canStop: false,
        details: liveSessions(readOnly),
      }),
    ]);

    expect(groups.flatMap((group) => group.rows.map((row) => [row.title, row.canStop]))).toEqual([
      ["operable", true],
      ["read-only", false],
    ]);
  });

  it("withholds stop in an unreachable environment and marks its rows unreachable", () => {
    const threads = [shell("offline", { status: "running" })];
    const [group] = deriveSessionGroups([
      environment(threads, { reachable: false, details: liveSessions(threads) }),
    ]);

    expect(group?.rows.map((row) => [row.title, row.reachable, row.canStop])).toEqual([
      ["offline", false, false],
    ]);
  });

  it("offers stop only while the thread has a live provider session to detach", () => {
    const threads = [
      shell("live", { status: "running" }),
      shell("loading", { status: "running" }),
      shell("released", { status: "failed" }),
      shell("crashed", { status: "failed" }),
      shell("detached", { status: "failed" }),
    ];
    const [group] = deriveSessionGroups([
      environment(threads, {
        details: new Map([
          [ThreadId.make("live"), detailWithSession("running")],
          [ThreadId.make("released"), detailWithSession("stopped")],
          [ThreadId.make("crashed"), detailWithSession("error")],
          [ThreadId.make("detached"), detailWithSession(null)],
        ]),
      }),
    ]);

    expect(Object.fromEntries(group?.rows.map((row) => [row.title, row.canStop]) ?? [])).toEqual({
      live: true,
      loading: false,
      released: false,
      crashed: false,
      detached: false,
    });
  });

  it("lists a finished thread as idle while its provider session stays attached", () => {
    const [group] = deriveSessionGroups([
      environment([
        { ...shell("attached", { status: "completed" }), providerSessionLive: true },
        { ...shell("released", { status: "completed" }), providerSessionLive: false },
      ]),
    ]);

    expect(group?.rows.map((row) => [row.title, row.status, row.canStop])).toEqual([
      ["attached", "idle", true],
    ]);
  });

  it("offers stop on a thread waiting on the user without loading its detail", () => {
    const [group] = deriveSessionGroups([
      environment([
        shell("approval", {
          status: "running",
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("approval-request"),
            kind: "command",
            createdAt: v2Now,
          },
        }),
      ]),
    ]);

    expect(group?.rows[0]?.canStop).toBe(true);
  });

  // Stopping detaches the session: the server interrupts the turn and releases its pending
  // requests, so the shell settles. A failed run stays failed; the shell has no session field.
  it("drops a thread once its stopped session settles the shell, except one in error", () => {
    const request = (kind: "command" | "user_input") => ({
      id: RuntimeRequestId.make(`${kind}-request`),
      kind,
      createdAt: v2Now,
    });
    const stopped = [
      shell("was-working", { status: "interrupted", activeRunId: null }),
      shell("was-approval", { status: "interrupted", pendingRuntimeRequest: null }),
      shell("was-input", { status: "interrupted", pendingRuntimeRequest: null }),
      shell("was-error", { status: "failed" }),
    ];
    const before = [
      shell("was-working", { status: "running", activeRunId: RunId.make("was-working-run") }),
      shell("was-approval", { status: "running", pendingRuntimeRequest: request("command") }),
      shell("was-input", { status: "running", pendingRuntimeRequest: request("user_input") }),
      shell("was-error", { status: "failed" }),
    ];
    const statuses = (threads: ReadonlyArray<EnvironmentThreadShell>, session: "ready" | null) =>
      deriveSessionGroups([
        environment(threads, {
          details: new Map(threads.map((thread) => [thread.id, detailWithSession(session)])),
        }),
      ]).flatMap((group) => group.rows.map((row) => [row.title, row.status, row.canStop]));

    expect(statuses(before, "ready")).toEqual([
      ["was-working", "working", true],
      ["was-approval", "approval", true],
      ["was-input", "input", true],
      ["was-error", "error", true],
    ]);
    expect(statuses(stopped, null)).toEqual([["was-error", "error", false]]);
  });

  it("keeps unchanged rows and groups when another thread changes", () => {
    const steady = shell("steady", { status: "running", updatedAt: earlier });
    const busy = shell("busy", { status: "running", updatedAt: earlier });
    const previous = deriveSessionGroups([environment([steady, busy])]);
    const next = deriveSessionGroups(
      [environment([steady, shell("busy", { status: "running", updatedAt: later })])],
      previous,
    );

    const rowOf = (groups: typeof previous, title: string) =>
      groups[0]?.rows.find((row) => row.title === title);
    expect(rowOf(next, "steady")).toBe(rowOf(previous, "steady"));
    expect(rowOf(next, "busy")).not.toBe(rowOf(previous, "busy"));
    expect(deriveSessionGroups([environment([steady, busy])], previous)).toBe(previous);
  });

  it("keeps an unreachable environment's last-known rows and restores them on reconnect", () => {
    const threads = [shell("working", { status: "running" })];
    const summarize = (reachable: boolean) =>
      deriveSessionGroups([environment(threads, { reachable })]).map((group) => ({
        label: group.label,
        reachable: group.reachable,
        rows: group.rows.map((row) => [row.title, row.status]),
      }));

    expect(summarize(false)).toEqual([
      { label: "This Mac", reachable: false, rows: [["working", "working"]] },
    ]);
    expect(summarize(true)).toEqual([
      { label: "This Mac", reachable: true, rows: [["working", "working"]] },
    ]);
  });
});

describe("deriveSessionGroups usage", () => {
  const providerThreadId = ProviderThreadId.make("provider-thread-current");
  const latestRunId = RunId.make("busy-run");
  const earlierRunId = RunId.make("earlier-run");
  const attempt = (id: string, runId: RunId) => ({ id: RunAttemptId.make(id), runId });
  const turn = (
    runAttemptId: string,
    ordinal: number,
    usage: { readonly inputTokens: number; readonly outputTokens: number },
    usedTokens: number,
  ) => ({
    providerThreadId,
    runAttemptId: RunAttemptId.make(runAttemptId),
    ordinal,
    tokenUsage: {
      usedTokens,
      maxTokens: 200_000,
      updatedAt: `2026-06-20T00:0${ordinal}:00.000Z`,
    },
    turnTokenUsage: {
      usageScope: "main_agent",
      usageStatus: "complete",
      hasSubagents: false,
      ...usage,
    },
  });
  const detail = {
    ...v2Projection,
    thread: { ...v2Projection.thread, activeProviderThreadId: providerThreadId },
    providerThreads: [{ id: providerThreadId, contextUsage: null, updatedAt: v2Now }],
    attempts: [
      attempt("earlier-attempt", earlierRunId),
      attempt("busy-attempt", latestRunId),
      attempt("busy-retry", latestRunId),
    ],
    providerTurns: [
      turn("earlier-attempt", 1, { inputTokens: 9_000, outputTokens: 9_000 }, 20_000),
      turn("busy-attempt", 2, { inputTokens: 1_200, outputTokens: 400 }, 40_000),
      turn("busy-retry", 3, { inputTokens: 300, outputTokens: 100 }, 50_000),
    ],
  } as unknown as SessionThreadDetail;

  const busy = () => shell("busy", { status: "running", latestRunId, activeRunId: latestRunId });

  it("reads context fill and the latest run's tokens from thread detail", () => {
    const [group] = deriveSessionGroups([
      environment([busy()], { details: new Map([[ThreadId.make("busy"), detail]]) }),
    ]);
    const usage = group?.rows[0]?.usage;

    expect({
      usedTokens: usage?.contextWindow?.usedTokens,
      maxTokens: usage?.contextWindow?.maxTokens,
      usedPercentage: usage?.contextWindow?.usedPercentage,
      latestRunTokens: usage?.latestRunTokens,
    }).toEqual({
      usedTokens: 50_000,
      maxTokens: 200_000,
      usedPercentage: 25,
      latestRunTokens: { inputTokens: 1_500, outputTokens: 500 },
    });
  });

  it("loads context for every row that holds a session, leaving failed threads out", () => {
    expect(
      (["working", "approval", "input", "idle", "error"] as const).filter(sessionLoadsDetail),
    ).toEqual(["working", "approval", "input", "idle"]);
  });

  it("leaves usage unknown until thread detail arrives", () => {
    const [group] = deriveSessionGroups([environment([busy()])]);

    expect(group?.rows[0]?.usage).toBeNull();
  });
});

describe("countRunningSessions", () => {
  it("counts working threads in reachable environments only", () => {
    expect(
      countRunningSessions([
        environment([
          shell("working", { status: "running" }),
          shell("idle", { status: "idle" }),
          shell("failed", { status: "failed" }),
          { ...shell("idle-session", { status: "completed" }), providerSessionLive: true },
          shell("approval", {
            status: "running",
            pendingRuntimeRequest: {
              id: RuntimeRequestId.make("approval-request"),
              kind: "command",
              createdAt: v2Now,
            },
          }),
        ]),
        environment([shell("stale", { status: "running" }, remote)], {
          environmentId: remote,
          reachable: false,
        }),
      ]),
    ).toBe(1);
  });
});

describe("worktreeSizeBatches", () => {
  it("asks each environment once for all its worktree threads", () => {
    const worktree = (id: string, environmentId = local) =>
      shell(
        id,
        { status: "running", worktreePath: `/workspace/.t3/worktrees/${id}` },
        environmentId,
      );

    expect(
      worktreeSizeBatches([
        worktree("local-b"),
        shell("main-checkout", { status: "running" }),
        worktree("remote-a", remote),
        worktree("local-a"),
      ]),
    ).toEqual([
      { environmentId: local, threadIds: ["local-a", "local-b"] },
      { environmentId: remote, threadIds: ["remote-a"] },
    ]);
  });

  it("splits an environment's threads at the request limit", () => {
    const threads = Array.from({ length: 501 }, (_, index) =>
      shell(`thread-${String(index).padStart(3, "0")}`, {
        status: "running",
        worktreePath: `/workspace/.t3/worktrees/${index}`,
      }),
    );

    expect(worktreeSizeBatches(threads).map((batch) => batch.threadIds.length)).toEqual([500, 1]);
  });
});

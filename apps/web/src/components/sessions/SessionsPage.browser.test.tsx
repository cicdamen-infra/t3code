import type { SessionGroup, SessionRow } from "@t3tools/client-runtime/state/session-list";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SessionsPage } from "./SessionsPage";

const local = EnvironmentId.make("environment-local");
const remote = EnvironmentId.make("environment-remote");
const offline = EnvironmentId.make("environment-offline");
const codex = ProviderInstanceId.make("codex");

function row(overrides: Partial<SessionRow> & Pick<SessionRow, "threadId" | "title">): SessionRow {
  return {
    environmentId: local,
    projectTitle: "Project",
    worktreePath: null,
    providerInstanceId: codex,
    model: "gpt-5.4",
    status: "working",
    lastActivityAt: "2026-06-20T00:00:00.000Z",
    usage: null,
    reachable: true,
    canStop: true,
    ...overrides,
  };
}

const groups: ReadonlyArray<SessionGroup> = [
  {
    environmentId: local,
    label: "This Mac",
    reachable: true,
    rows: [
      row({
        threadId: ThreadId.make("thread-worktree"),
        title: "Fix the build",
        worktreePath: "/workspace/.t3/worktrees/fix-build",
        status: "approval",
        usage: {
          contextWindow: {
            usedTokens: 50_000,
            maxTokens: 200_000,
            usedPercentage: 25,
          } as NonNullable<SessionRow["usage"]>["contextWindow"],
          latestRunTokens: { inputTokens: 1_500, outputTokens: 500 },
        },
      }),
    ],
  },
  {
    environmentId: remote,
    label: "Build server",
    reachable: true,
    rows: [
      row({
        environmentId: remote,
        threadId: ThreadId.make("thread-main"),
        title: "Write docs",
        status: "error",
        canStop: false,
      }),
    ],
  },
  {
    environmentId: offline,
    label: "Laptop",
    reachable: false,
    rows: [
      row({
        environmentId: offline,
        threadId: ThreadId.make("thread-offline"),
        title: "Refactor auth",
        reachable: false,
        canStop: false,
      }),
    ],
  },
];

const diskSizes = vi.hoisted(() => ({
  refresh: vi.fn(),
  result: null as unknown,
}));

const stopSession = vi.hoisted(() => vi.fn());
vi.mock(import("~/state/use-orchestration-command"), async (original) => ({
  ...(await original()),
  useOrchestrationCommand: (() => stopSession) as never,
}));
vi.mock(import("~/state/sessions"), async (original) => ({
  ...(await original()),
  useSessionGroups: () => groups,
  useSessionDiskSize: (() => diskSizes.result) as never,
  useRefreshSessionDiskSizes: () => diskSizes.refresh,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentProviders: (() =>
    new Map([[local, [{ instanceId: codex, displayName: "Codex" }]]])) as never,
}));

describe("SessionsPage", () => {
  it("lists sessions by environment and opens a thread from its row", async () => {
    diskSizes.result = AsyncResult.success(3 * 1024 * 1024);
    await using screen = await render(<SessionsPage />, { router: "/sessions" });

    await expect.element(screen.getByText("Context · last run")).toBeVisible();
    const mac = screen.getByRole("region", { name: "This Mac" });
    await expect.element(mac.getByText("Fix the build")).toBeVisible();
    await expect.element(mac.getByText("fix-build")).toBeVisible();
    await expect.element(mac.getByText("Codex")).toBeVisible();
    await expect.element(mac.getByText("Waiting on approval")).toBeVisible();
    await expect.element(mac.getByText("25% context")).toBeVisible();
    await expect.element(mac.getByText("1.5k in · 500 out")).toBeVisible();

    const buildServer = screen.getByRole("region", { name: "Build server" });
    await expect.element(buildServer.getByText("Main checkout")).toBeVisible();
    await expect.element(buildServer.getByText("Error")).toBeVisible();
    // A failed thread doesn't load its detail, so its usage stays blank instead of loading.
    await expect.element(buildServer.getByLabelText("Loading usage")).not.toBeInTheDocument();

    await userEvent.click(mac.getByRole("button", { name: /Fix the build/ }));
    expect(screen.router?.state.location.pathname).toBe("/environment-local/thread-worktree");
  });

  it("shows worktree disk sizes and re-measures them on request", async () => {
    diskSizes.result = AsyncResult.success(3 * 1024 * 1024);
    await using screen = await render(<SessionsPage />, { router: "/sessions" });

    const mac = screen.getByRole("region", { name: "This Mac" });
    await expect.element(mac.getByLabelText("Disk size")).toHaveTextContent("3.00 MB");
    const buildServer = screen.getByRole("region", { name: "Build server" });
    await expect.element(buildServer.getByLabelText("Disk size")).toHaveTextContent("–");

    await userEvent.click(screen.getByRole("button", { name: "Refresh disk sizes" }));
    expect(diskSizes.refresh).toHaveBeenCalledOnce();
  });

  it("shows a worktree that is still being measured, and one that could not be", async () => {
    diskSizes.result = AsyncResult.initial(true);
    {
      await using screen = await render(<SessionsPage />, { router: "/sessions" });
      const mac = screen.getByRole("region", { name: "This Mac" });
      await expect.element(mac.getByLabelText("Measuring disk size")).toBeVisible();
    }

    diskSizes.result = AsyncResult.success(null);
    await using screen = await render(<SessionsPage />, { router: "/sessions" });
    const mac = screen.getByRole("region", { name: "This Mac" });
    await expect.element(mac.getByLabelText("Disk size")).toHaveTextContent("Unknown");
  });

  it("stops a session through the session-detach command where the environment allows it", async () => {
    stopSession.mockResolvedValue(AsyncResult.success({ sequence: 1 }));
    await using screen = await render(<SessionsPage />, { router: "/sessions" });

    const buildServer = screen.getByRole("region", { name: "Build server" });
    await expect.element(buildServer.getByText("Write docs")).toBeVisible();
    await expect
      .element(buildServer.getByRole("button", { name: "Stop session" }))
      .not.toBeInTheDocument();

    const mac = screen.getByRole("region", { name: "This Mac" });
    await userEvent.hover(mac.getByRole("button", { name: "Stop session" }));
    await expect.element(screen.getByText("Stop session")).toBeVisible();
    await userEvent.click(mac.getByRole("button", { name: "Stop session" }));
    expect(stopSession).toHaveBeenCalledWith({
      environmentId: local,
      input: { threadId: ThreadId.make("thread-worktree") },
    });
    expect(screen.router?.state.location.pathname).toBe("/sessions");
  });

  it("marks an unreachable environment and disables its rows", async () => {
    await using screen = await render(<SessionsPage />, { router: "/sessions" });

    const laptop = screen.getByRole("region", { name: "Laptop" });
    await expect.element(laptop.getByText("Unreachable")).toBeVisible();
    await expect.element(laptop.getByRole("button", { name: /Refactor auth/ })).toBeDisabled();
    await expect
      .element(laptop.getByRole("button", { name: "Stop session" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("region", { name: "This Mac" }).getByText("Unreachable"))
      .not.toBeInTheDocument();
  });
});

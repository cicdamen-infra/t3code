import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";

const state = vi.hoisted(() => ({
  providers: null as unknown,
  scanning: new Set<string>(),
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => state.providers) as never,
    },
  };
});
// Scan timing belongs to the client runtime; this view only renders the flag.
vi.mock(import("../chat/useProviderWorkspaceSnapshotRefresh"), () => ({
  useProviderWorkspaceSnapshotRefresh: ({ instanceId }) => ({
    refresh: () => {},
    scanning: instanceId !== undefined && state.scanning.has(instanceId),
  }),
}));

import { ProjectCommandsSettings } from "./ProjectCommandsSettings";

const environmentId = EnvironmentId.make("local");
const workspaceRoot = "/repo/app";
const claudeId = ProviderInstanceId.make("claudeAgent");
const codexId = ProviderInstanceId.make("codex");

function provider(
  instanceId: ProviderInstanceId,
  driver: string,
  workspace: Partial<NonNullable<ServerProvider["workspaceSnapshots"]>[number]>,
): ServerProvider {
  return {
    instanceId,
    driver: ProviderDriverKind.make(driver),
    installed: true,
    enabled: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-01T00:00:00.000Z",
    models: [],
    skills: [],
    slashCommands: [{ name: "machine-only" }],
    workspaceSnapshots: [
      {
        cwd: workspaceRoot,
        checkedAt: "2026-12-01T00:00:00.000Z",
        slashCommands: [],
        skills: [],
        ...workspace,
      },
    ],
    setup: { canAuthenticate: true, canInstall: false },
  };
}

const mainCheckout = {
  physicalProjectKey: "local:/repo/app",
  environmentId,
  environmentLabel: null,
  workspaceRoot,
};

async function renderCommands(
  providers: ReadonlyArray<ServerProvider>,
  members: ReadonlyArray<typeof mainCheckout> = [mainCheckout],
) {
  state.providers = Atom.make<ReadonlyArray<ServerProvider> | null>(providers).pipe(Atom.keepAlive);
  return render(
    <AppAtomRegistryProvider>
      <ProjectCommandsSettings members={members} />
    </AppAtomRegistryProvider>,
  );
}

describe("ProjectCommandsSettings", () => {
  it("lists the workspace's commands and skills for the picked provider instance", async () => {
    state.scanning.clear();
    await using _screen = await renderCommands([
      provider(claudeId, "claudeAgent", {
        slashCommands: [
          { name: "review", description: "Review the diff", input: { hint: "<branch>" } },
          { name: "deploy" },
        ],
        skills: [
          {
            name: "deploy",
            description: "Ship to staging",
            path: "/repo/app/.claude/skills/deploy/SKILL.md",
            enabled: true,
          },
        ],
      }),
      provider(codexId, "codex", { slashCommands: [{ name: "goal", description: "Set a goal" }] }),
    ]);

    await expect.element(page.getByText("/review")).toBeVisible();
    await expect.element(page.getByText("Review the diff")).toBeVisible();
    await expect.element(page.getByText("<branch>")).toBeVisible();
    await expect.element(page.getByText("/skill:deploy")).toBeVisible();
    await expect.element(page.getByText("Ship to staging")).toBeVisible();
    // The skill replaces its same-name command, as in the composer's slash menu.
    await expect.element(page.getByText("/deploy", { exact: true })).not.toBeInTheDocument();
    await expect.element(page.getByText("/machine-only")).not.toBeInTheDocument();
    // Without a builtin flag the view can't tell the provider's commands from the user's.
    await expect.element(page.getByRole("group", { name: "Custom" })).not.toBeInTheDocument();

    await userEvent.click(page.getByRole("combobox", { name: "Provider instance" }));
    await userEvent.click(page.getByRole("option", { name: "Codex" }));

    await expect.element(page.getByText("/goal")).toBeVisible();
    await expect.element(page.getByText("/review")).not.toBeInTheDocument();
  });

  it("groups commands into Built-in and Custom when the provider reports which is which", async () => {
    state.scanning.clear();
    await using _screen = await renderCommands([
      provider(claudeId, "claudeAgent", {
        slashCommands: [
          { name: "compact", builtin: true },
          { name: "ship", description: "Ship the branch" },
        ],
        skills: [
          {
            name: "deploy",
            path: "/repo/app/.claude/skills/deploy/SKILL.md",
            enabled: true,
          },
          {
            name: "review",
            path: "/opt/provider/skills/review/SKILL.md",
            scope: "system",
            enabled: true,
          },
        ],
      }),
    ]);

    const builtin = page.getByRole("group", { name: "Built-in" });
    await expect.element(builtin.getByText("/skill:review")).toBeVisible();
    const custom = page.getByRole("group", { name: "Custom" });
    await expect.element(builtin.getByText("/compact")).toBeVisible();
    await expect.element(builtin.getByText("/ship")).not.toBeInTheDocument();
    await expect.element(custom.getByText("/ship")).toBeVisible();
    await expect.element(custom.getByText("/skill:deploy")).toBeVisible();
    await expect.element(custom.getByText("/compact")).not.toBeInTheDocument();
  });

  it("shows a loading state instead of an empty list while the workspace is scanned", async () => {
    state.scanning = new Set([claudeId]);
    await using _screen = await renderCommands([
      provider(claudeId, "claudeAgent", { slashCommandsPending: true }),
    ]);

    await expect.element(page.getByText("Loading commands…")).toBeVisible();
    await expect.element(page.getByText("No commands")).not.toBeInTheDocument();
  });

  it("shows one section with a checkout picker when the project has several checkouts", async () => {
    state.scanning.clear();
    const otherRoot = "/repo/app-feature";
    const claude = provider(claudeId, "claudeAgent", {
      slashCommands: [{ name: "review" }],
    });
    await using screen = await renderCommands(
      [
        {
          ...claude,
          workspaceSnapshots: [
            ...(claude.workspaceSnapshots ?? []),
            {
              cwd: otherRoot,
              checkedAt: "2026-12-01T00:00:00.000Z",
              slashCommands: [{ name: "ship" }],
              skills: [],
            },
          ],
        },
      ],
      [
        mainCheckout,
        { ...mainCheckout, physicalProjectKey: `local:${otherRoot}`, workspaceRoot: otherRoot },
      ],
    );

    expect(screen.container.querySelectorAll("#project-commands")).toHaveLength(1);
    await expect.element(page.getByText("/review")).toBeVisible();

    await userEvent.click(page.getByRole("combobox", { name: "Checkout" }));
    await userEvent.click(page.getByRole("option", { name: new RegExp(otherRoot) }));

    await expect.element(page.getByText("/ship")).toBeVisible();
    await expect.element(page.getByText("/review")).not.toBeInTheDocument();
  });
});

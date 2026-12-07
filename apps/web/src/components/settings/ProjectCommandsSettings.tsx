import { useAtomValue } from "@effect/atom-react";
import {
  dedupeProviderSkillsByName,
  getProviderSlashCommandsForSlashMenu,
  isProviderSkillUserInvocable,
  resolveProviderSkillsForCwd,
  resolveProviderSlashCommandsForCwd,
} from "@t3tools/client-runtime/providerSkills";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import type { ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { serverEnvironment } from "../../state/server";
import { useProviderWorkspaceSnapshotRefresh } from "../chat/useProviderWorkspaceSnapshotRefresh";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsSection } from "./settingsLayout";

type CommandsMember = Pick<
  SidebarProjectGroupMember,
  "physicalProjectKey" | "environmentId" | "environmentLabel" | "workspaceRoot" | "isScratch"
>;

interface CommandRow {
  readonly key: string;
  readonly label: string;
  readonly description: string | undefined;
  readonly hint: string | undefined;
  readonly builtin: boolean;
}

interface CommandGroups {
  readonly rows: ReadonlyArray<CommandRow>;
  /** Whether the provider reports which commands it ships, so rows can split into Built-in and Custom. */
  readonly grouped: boolean;
}

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];

/** The slash commands and skills a checkout's provider instances offer, as the composer's slash menu lists them. */
export function ProjectCommandsSettings({ members }: { members: ReadonlyArray<CommandsMember> }) {
  const checkouts = members.filter((member) => !member.isScratch);
  const [pickedCheckoutKey, setPickedCheckoutKey] = useState<string | null>(null);
  const checkout =
    checkouts.find((member) => member.physicalProjectKey === pickedCheckoutKey) ??
    checkouts[0] ??
    null;
  if (checkout === null) return null;
  return (
    <CheckoutCommands
      member={checkout}
      checkouts={checkouts}
      onPickCheckout={setPickedCheckoutKey}
    />
  );
}

function commandRows(provider: ServerProvider, cwd: string): CommandGroups {
  const skills = dedupeProviderSkillsByName(
    resolveProviderSkillsForCwd(provider, cwd).filter(isProviderSkillUserInvocable),
  );
  const commands = getProviderSlashCommandsForSlashMenu(
    resolveProviderSlashCommandsForCwd(provider, cwd),
    skills,
  );
  return {
    grouped: commands.some((command) => command.builtin !== undefined),
    rows: [
      ...commands.map((command) => ({
        key: `command:${command.name}`,
        label: `/${command.name}`,
        description: command.description,
        hint: command.input?.hint,
        builtin: command.builtin === true,
      })),
      ...skills.map((skill) => ({
        key: `skill:${skill.name}`,
        label: `/skill:${skill.name}`,
        description: skill.shortDescription ?? skill.description,
        hint: undefined,
        builtin: skill.scope === "system",
      })),
    ],
  };
}

function CommandRows({ rows }: { rows: ReadonlyArray<CommandRow> }) {
  return rows.map((row) => (
    <SettingsRow
      key={row.key}
      title={
        <span className="flex min-w-0 items-baseline gap-2">
          <code className="truncate font-mono">{row.label}</code>
          {row.hint ? (
            <code className="truncate font-mono text-xs text-muted-foreground">{row.hint}</code>
          ) : null}
        </span>
      }
      description={row.description}
    />
  ));
}

function CommandGroup({ title, rows }: { title: string; rows: ReadonlyArray<CommandRow> }) {
  const headingId = useId();
  if (rows.length === 0) return null;
  return (
    <div role="group" aria-labelledby={headingId}>
      <h3
        id={headingId}
        className="px-3 pt-2.5 pb-1 text-xs font-medium text-muted-foreground sm:px-4"
      >
        {title}
      </h3>
      <CommandRows rows={rows} />
    </div>
  );
}

function checkoutLabel(member: CommandsMember, environmentFallback: string) {
  return `${member.environmentLabel ?? environmentFallback} · ${member.workspaceRoot}`;
}

function CheckoutCommands({
  member,
  checkouts,
  onPickCheckout,
}: {
  member: CommandsMember;
  checkouts: ReadonlyArray<CommandsMember>;
  onPickCheckout: (physicalProjectKey: string) => void;
}) {
  const gt = useGT();
  const providers = (
    useAtomValue(serverEnvironment.providersValueAtom(member.environmentId)) ?? NO_PROVIDERS
  ).filter((provider) => provider.enabled);
  const [pickedId, setPickedId] = useState<ProviderInstanceId | null>(null);
  const selected =
    providers.find((provider) => provider.instanceId === pickedId) ?? providers[0] ?? null;
  const { scanning } = useProviderWorkspaceSnapshotRefresh({
    environmentId: member.environmentId,
    gitCwd: member.workspaceRoot,
    instanceId: selected?.instanceId,
  });
  if (selected === null) return null;
  const { rows, grouped } = commandRows(selected, member.workspaceRoot);
  const environmentFallback = gt`Environment`;

  return (
    <SettingsSection
      id="project-commands"
      title={gt`Commands`}
      headerAction={
        <div className="flex min-w-0 items-center gap-2">
          {checkouts.length > 1 ? (
            <Select
              value={member.physicalProjectKey}
              onValueChange={(value) => {
                if (value !== null) onPickCheckout(value);
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Checkout`} className="min-w-0">
                <SelectValue>{checkoutLabel(member, environmentFallback)}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {checkouts.map((checkout) => (
                  <SelectItem key={checkout.physicalProjectKey} value={checkout.physicalProjectKey}>
                    {checkoutLabel(checkout, environmentFallback)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          <Select
            value={selected.instanceId}
            onValueChange={(value) => setPickedId(value as ProviderInstanceId)}
          >
            <SelectTrigger size="sm" aria-label={gt`Provider instance`}>
              <SelectValue>{resolveProviderInstanceDisplayName(selected)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {providers.map((provider) => (
                <SelectItem key={provider.instanceId} value={provider.instanceId}>
                  {resolveProviderInstanceDisplayName(provider)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      }
    >
      {scanning ? (
        <p role="status" className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
          <T>Loading commands…</T>
        </p>
      ) : rows.length === 0 ? (
        <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
          <T>No commands</T>
        </p>
      ) : grouped ? (
        <>
          <CommandGroup title={gt`Built-in`} rows={rows.filter((row) => row.builtin)} />
          <CommandGroup title={gt`Custom`} rows={rows.filter((row) => !row.builtin)} />
        </>
      ) : (
        <CommandRows rows={rows} />
      )}
    </SettingsSection>
  );
}

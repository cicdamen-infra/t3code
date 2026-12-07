import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  sessionLoadsDetail,
  type SessionRow,
  type SessionStatus,
} from "@t3tools/client-runtime/state/session-list";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { ActivityIcon, RefreshCwIcon, SquareIcon } from "lucide-react";
import { memo } from "react";

import { isElectron } from "~/env";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { formatBytes } from "../../lib/formatBytes";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useEnvironmentProviders } from "../../state/environments";
import {
  useRefreshSessionDiskSizes,
  useSessionDiskSize,
  useSessionGroups,
} from "../../state/sessions";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

// Shared by the header and every row so the columns line up.
const COLUMN = {
  provider: "hidden w-40 min-w-0 sm:flex",
  status: "w-36 shrink-0",
  lastActive: "hidden w-20 shrink-0 text-right md:block",
  usage: "w-28 shrink-0 text-right",
  disk: "hidden w-16 shrink-0 text-right md:block",
  stop: "size-7 shrink-0 sm:size-6",
} as const;

const STATUS_VARIANT = {
  approval: "warning",
  input: "info",
  working: "secondary",
  error: "error",
  idle: "outline",
} as const satisfies Record<SessionStatus, string>;

function SessionStatusBadge({ status }: { readonly status: SessionStatus }) {
  const gt = useGT();
  const label = {
    approval: gt({ context: "session status" })`Waiting on approval`,
    input: gt({ context: "session status" })`Waiting on input`,
    working: gt({ context: "session status" })`Working`,
    error: gt({ context: "session status" })`Error`,
    idle: gt({ context: "session status" })`Idle`,
  }[status];
  return <Badge variant={STATUS_VARIANT[status]}>{label}</Badge>;
}

function LastActivity({ at }: { readonly at: string }) {
  const relative = useRelativeTimeState(at);
  return relative.status === "relative" ? relative.label : null;
}

function worktreeName(path: string) {
  return path.split(/[\\/]/).findLast((segment) => segment.length > 0) ?? path;
}

function SessionUsage({ row }: { readonly row: SessionRow }) {
  const gt = useGT();
  const formattingLocale = useFormattingLocale();
  const usage = row.usage;
  if (usage === null && !sessionLoadsDetail(row.status)) {
    return <span className="text-muted-foreground">–</span>;
  }
  if (usage === null) {
    return (
      <span className="text-muted-foreground" aria-label={gt`Loading usage`}>
        …
      </span>
    );
  }
  const context = usage.contextWindow;
  const tokens = usage.latestRunTokens;
  return (
    <span className="flex flex-col items-end tabular-nums">
      <span>
        {context === null
          ? null
          : context.usedPercentage === null
            ? formatContextWindowTokens(context.usedTokens, formattingLocale)
            : gt({ context: "share of the context window in use" })`${{
                percent: Math.round(context.usedPercentage),
              }}% context`}
      </span>
      {tokens === null ? null : (
        <span className="text-xs text-muted-foreground">
          {gt({ context: "input and output tokens of the latest turn" })`${{
            input: formatContextWindowTokens(tokens.inputTokens, formattingLocale),
          }} in · ${{ output: formatContextWindowTokens(tokens.outputTokens, formattingLocale) }} out`}
        </span>
      )}
    </span>
  );
}

function MeasuredDiskSize({ row }: { readonly row: SessionRow }) {
  const gt = useGT();
  const size = useSessionDiskSize(row);
  if (AsyncResult.isInitial(size)) return <span aria-label={gt`Measuring disk size`}>…</span>;
  return AsyncResult.isSuccess(size) && size.value !== null
    ? formatBytes(size.value)
    : gt({ context: "disk size of a worktree that could not be measured" })`Unknown`;
}

function SessionDiskSize({ row }: { readonly row: SessionRow }) {
  const gt = useGT();
  return (
    <span
      aria-label={gt`Disk size`}
      className={`${COLUMN.disk} text-xs tabular-nums text-muted-foreground`}
    >
      {row.worktreePath === null ? "–" : <MeasuredDiskSize row={row} />}
    </span>
  );
}

function StopSessionButton({ row }: { readonly row: SessionRow }) {
  const gt = useGT();
  const stopSession = useOrchestrationCommand(threadEnvironment.stopSession);
  const label = gt`Stop session`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            className="shrink-0"
            aria-label={label}
            onClick={() => {
              void stopSession({
                environmentId: row.environmentId,
                input: { threadId: row.threadId },
              });
            }}
          />
        }
      >
        <SquareIcon />
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

// Rows keep their identity while unchanged, so one thread's update doesn't re-render the rest.
function SessionColumnHeaders() {
  return (
    <div
      aria-hidden
      className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background pr-2 text-xs text-muted-foreground"
    >
      <div className="flex min-w-0 flex-1 items-center gap-4 px-4 py-2">
        <span className="flex-1">
          <T context="sessions table column">Session</T>
        </span>
        <span className={COLUMN.provider}>
          <T context="sessions table column">Provider</T>
        </span>
        <span className={COLUMN.status}>
          <T context="sessions table column">Status</T>
        </span>
        <span className={COLUMN.lastActive}>
          <T context="sessions table column">Last active</T>
        </span>
        <span className={COLUMN.usage}>
          <T context="sessions table column: context fill and the latest run's tokens">
            Context · last run
          </T>
        </span>
        <span className={COLUMN.disk}>
          <T context="sessions table column: worktree size on disk">Disk</T>
        </span>
      </div>
      <span className={COLUMN.stop} />
    </div>
  );
}

const SessionListRow = memo(function SessionListRow({
  row,
  providerLabel,
}: {
  readonly row: SessionRow;
  readonly providerLabel: string;
}) {
  const navigate = useNavigate();
  const gt = useGT();
  const openThread = () => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(row.environmentId, row.threadId)),
    });
  };
  return (
    <li
      className={`flex items-center gap-2 pr-2 transition-colors ${row.reachable ? "hover:bg-accent/50" : "opacity-50"}`}
    >
      <button
        type="button"
        onClick={openThread}
        disabled={!row.reachable}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-4 px-4 py-3 text-left text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate font-medium">{row.title}</span>
          <span className="truncate text-xs text-muted-foreground">
            {row.projectTitle ?? gt`Unknown project`}
            {" · "}
            {row.worktreePath === null ? (
              <span>
                <T context="a thread working in the project folder, not a worktree">
                  Main checkout
                </T>
              </span>
            ) : (
              <span>{worktreeName(row.worktreePath)}</span>
            )}
          </span>
        </span>
        <span className={`${COLUMN.provider} flex-col text-xs text-muted-foreground`}>
          <span className="truncate">{providerLabel}</span>
          <span className="truncate">{row.model}</span>
        </span>
        <span className={COLUMN.status}>
          <SessionStatusBadge status={row.status} />
        </span>
        <span className={`${COLUMN.lastActive} text-xs text-muted-foreground`}>
          <LastActivity at={row.lastActivityAt} />
        </span>
        <span className={`${COLUMN.usage} text-xs`}>
          <SessionUsage row={row} />
        </span>
        <SessionDiskSize row={row} />
      </button>
      {row.canStop ? <StopSessionButton row={row} /> : <span aria-hidden className={COLUMN.stop} />}
    </li>
  );
});

export function SessionsPage() {
  const gt = useGT();
  const groups = useSessionGroups();
  const refreshDiskSizes = useRefreshSessionDiskSizes();
  const providersByEnvironment = useEnvironmentProviders();
  const providerLabel = (row: SessionRow) =>
    providersByEnvironment
      .get(row.environmentId)
      ?.find((provider) => provider.instanceId === row.providerInstanceId)?.displayName ??
    row.providerInstanceId;

  return (
    <SidebarInset
      {...workspaceAreaProps("sessions", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Running sessions breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Running sessions</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {groups.length === 0 ? null : (
            <Button variant="outline" size="sm" onClick={refreshDiskSizes}>
              <RefreshCwIcon />
              <T>Refresh disk sizes</T>
            </Button>
          )}
        </WorkspacePageHeader>
        {groups.length === 0 ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ActivityIcon />
                </EmptyMedia>
                <EmptyTitle>
                  <T>No running sessions</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>Sessions that are working, idle, waiting on you or in error show up here.</T>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <SessionColumnHeaders />
            {groups.map((group) => (
              <section key={group.environmentId} aria-label={group.label}>
                <h2 className="flex items-center gap-2 border-b bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">
                  {group.label}
                  {group.reachable ? null : (
                    <Badge variant="outline" size="sm">
                      <T context="an environment the client can't currently connect to">
                        Unreachable
                      </T>
                    </Badge>
                  )}
                </h2>
                <ul className="divide-y border-b">
                  {group.rows.map((row) => (
                    <SessionListRow
                      key={row.threadId}
                      row={row}
                      providerLabel={providerLabel(row)}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </SidebarInset>
  );
}

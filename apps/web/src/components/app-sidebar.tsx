"use client";

import { useQuery } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@track0/ui/components/dropdown-menu";
import { cn } from "@track0/ui/lib/utils";
import {
  BotIcon,
  BoxIcon,
  ChartColumnIcon,
  ChartGanttIcon,
  ChevronsUpDownIcon,
  CircleUserIcon,
  DownloadIcon,
  InboxIcon,
  KeyRoundIcon,
  LayersIcon,
  LockIcon,
  PenSquareIcon,
  PlugIcon,
  PlusIcon,
  ScrollTextIcon,
  SearchIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  TagIcon,
  UsersIcon,
  WebhookIcon,
  ZapIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { useCreateIssue } from "@/components/create-issue-dialog";
import { CreateTeamDialog } from "@/components/create-team-dialog";
import { cycleTitle, daysLeft, useTeamCycles } from "@/lib/cycles";
import type { Team } from "@/lib/types";
import { useViews } from "@/lib/views";
import { useMyWorkspaces, useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

const WHITESPACE = /\s+/u;

function NavLink({
  href,
  icon,
  badge,
  exact,
  children,
}: {
  href: string;
  icon?: React.ReactNode;
  /** A count shown at the right, such as unread notifications. */
  badge?: number;
  /** Active only on this exact page, not on the pages under it. */
  exact?: boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const active =
    pathname === href || (!exact && pathname.startsWith(`${href}/`));
  return (
    <Link
      aria-current={active ? "page" : undefined}
      className={cn(
        "group/nav flex h-8 items-center gap-2.5 rounded-md px-3 text-sm transition-colors",
        active
          ? "bg-background text-foreground ring-border/60 font-medium shadow-xs ring-1"
          : "text-foreground/70 hover:bg-foreground/5 hover:text-foreground"
      )}
      // Built from route params, which typedRoutes can't check statically.
      href={{ pathname: href }}
    >
      {icon ? (
        <span
          className={cn(
            "flex size-4 shrink-0 items-center justify-center [&_svg]:size-4",
            active && "text-brand"
          )}
        >
          {icon}
        </span>
      ) : null}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {badge !== undefined && badge > 0 ? (
        <span className="bg-brand min-w-5 rounded-full px-1.5 text-center text-[11px] leading-5 font-medium text-white tabular-nums">
          {badge > 99 ? "99+" : String(badge)}
        </span>
      ) : null}
    </Link>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-muted-foreground flex h-7 items-center justify-between px-3 text-xs font-medium">
      {children}
    </div>
  );
}

/** The workspace's initials on the brand color, as c0 marks an academy. */
function initials(name: string) {
  return (
    name
      .split(WHITESPACE)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0])
      .join("")
      .toUpperCase() || "?"
  );
}

function WorkspaceMenu() {
  const { workspace } = useWorkspace();
  const workspaces = useMyWorkspaces();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            className="h-10 w-full justify-start gap-2 px-2"
            variant="ghost"
          />
        }
      >
        <span className="bg-brand flex size-7 shrink-0 items-center justify-center rounded-md text-xs font-semibold text-white">
          {initials(workspace.name)}
        </span>
        <span className="min-w-0 flex-1 truncate text-left text-sm font-medium">
          {workspace.name}
        </span>
        <ChevronsUpDownIcon className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
          {(workspaces.data ?? []).map((entry) => (
            <DropdownMenuItem
              key={entry.id}
              onClick={() => window.location.assign(`/${entry.slug}/my-issues`)}
            >
              <span className="bg-brand flex size-6 shrink-0 items-center justify-center rounded text-[10px] font-semibold text-white">
                {initials(entry.name)}
              </span>
              <span className="truncate">{entry.name}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => window.location.assign("/onboarding")}>
          <PlusIcon /> Create workspace
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SavedViews() {
  const { workspace } = useWorkspace();
  const views = useViews();
  if (!views.data?.length) {
    return null;
  }
  return (
    <nav aria-label="Saved views" className="grid gap-0.5">
      <SectionLabel>Views</SectionLabel>
      {views.data.map((view) => (
        <NavLink
          href={`/${workspace.slug}/views/${view.id}`}
          icon={view.shared ? <LayersIcon /> : <LockIcon />}
          key={view.id}
        >
          {view.name}
        </NavLink>
      ))}
    </nav>
  );
}

/**
 * The current cycle of the team you're looking at (or your first team), with
 * its progress, where c0 shows the plan.
 */
function CycleCard({ team }: { team: Team | undefined }) {
  const { workspace } = useWorkspace();
  const cycles = useTeamCycles(team?.id);
  const current = cycles.data?.find((cycle) => cycle.status === "current");
  if (!(team && current)) {
    return null;
  }
  const done = current.completedCount;
  const total = current.issueCount;
  const share = total > 0 ? Math.min(1, done / total) : 0;
  const left = daysLeft(current);
  return (
    <Link
      className="border-border bg-background/60 hover:bg-background mx-1 flex flex-col gap-2 rounded-lg border px-3 py-2.5 text-xs transition-colors"
      href={{
        pathname: `/${workspace.slug}/team/${team.key}/cycles/${current.number}`,
      }}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="truncate font-medium">{cycleTitle(current)}</span>
        <span className="text-muted-foreground shrink-0">
          {left === 1 ? "1 day left" : `${left} days left`}
        </span>
      </span>
      <meter
        aria-label={`${team.name} cycle progress`}
        className="sr-only"
        max={Math.max(total, 1)}
        min={0}
        value={done}
      />
      <span
        aria-hidden
        className="bg-foreground/10 h-1 overflow-hidden rounded-full"
      >
        <span
          className="bg-brand block h-full rounded-full"
          style={{ width: `${share * 100}%` }}
        />
      </span>
      <span className="text-muted-foreground tabular-nums">
        {done} of {total} issues done
      </span>
    </Link>
  );
}

export function AppSidebar() {
  const { workspace, teams, me, members } = useWorkspace();
  const pathname = usePathname();
  const myRole = members.find((entry) => entry.id === me.id)?.role ?? "";
  // Guests see their teams' issues; projects and settings are for members.
  const isGuest = myRole.startsWith("guest");
  const isAdmin = myRole.startsWith("owner") || myRole.startsWith("admin");
  const unread = useQuery(
    orpc.notifications.unreadCount.queryOptions({
      input: { workspaceId: workspace.id },
    })
  );
  const { open: openCreateIssue } = useCreateIssue();
  const base = `/${workspace.slug}`;
  // The team whose pages are open shows its own pages under its name.
  const activeTeam = teams.find((team) =>
    pathname.startsWith(`${base}/team/${team.key}`)
  );

  return (
    <aside className="text-foreground flex w-60 shrink-0 flex-col">
      <div className="flex items-center gap-1 px-2 pt-2.5 pb-1">
        <div className="min-w-0 flex-1">
          <WorkspaceMenu />
        </div>
        <Button
          aria-label="New issue (C)"
          onClick={() => openCreateIssue()}
          size="icon-sm"
          title="New issue (C)"
          variant="ghost"
        >
          <PenSquareIcon />
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-y-contain px-2 py-3">
        <button
          className="border-border/70 bg-background/60 text-muted-foreground hover:bg-background hover:text-foreground flex h-8 items-center gap-2.5 rounded-md border px-3 text-sm transition-colors"
          onClick={() =>
            document.dispatchEvent(new CustomEvent("track0:command-menu"))
          }
          type="button"
        >
          <SearchIcon className="size-4 shrink-0" />
          <span className="flex-1 text-left">Search</span>
          <kbd className="border-border bg-background rounded border px-1 font-sans text-[10px] leading-4">
            ⌘K
          </kbd>
        </button>

        <nav aria-label="You" className="grid gap-0.5">
          <NavLink
            badge={unread.data?.count}
            href={`${base}/inbox`}
            icon={<InboxIcon />}
          >
            Inbox
          </NavLink>
          <NavLink href={`${base}/my-issues`} icon={<CircleUserIcon />}>
            My issues
          </NavLink>
          {isGuest ? null : (
            <NavLink href={`${base}/projects`} icon={<BoxIcon />}>
              Projects
            </NavLink>
          )}
          {isGuest ? null : (
            <NavLink href={`${base}/roadmap`} icon={<ChartGanttIcon />}>
              Roadmap
            </NavLink>
          )}
          {isGuest ? null : (
            <NavLink href={`${base}/insights`} icon={<ChartColumnIcon />}>
              Insights
            </NavLink>
          )}
        </nav>

        <nav aria-label="Teams" className="grid gap-0.5">
          <SectionLabel>
            Teams
            {isGuest ? null : <CreateTeamDialog />}
          </SectionLabel>
          {teams.map((team) => (
            <div className="grid gap-0.5" key={team.id}>
              <NavLink
                exact
                href={`${base}/team/${team.key}`}
                icon={
                  <span className="bg-muted text-muted-foreground inline-flex h-4 min-w-4 items-center justify-center rounded px-0.5 font-mono text-[9px] font-medium">
                    {team.key.slice(0, 3)}
                  </span>
                }
              >
                <span className="flex items-center gap-1.5">
                  {team.name}
                  {team.private ? (
                    <LockIcon
                      aria-label="Private team"
                      className="text-muted-foreground size-3"
                    />
                  ) : null}
                </span>
              </NavLink>
              {activeTeam?.id === team.id ? (
                <div className="grid gap-0.5 pl-6">
                  {team.triageEnabled ? (
                    <NavLink href={`${base}/team/${team.key}/triage`}>
                      Triage
                    </NavLink>
                  ) : null}
                  <NavLink href={`${base}/team/${team.key}/cycles`}>
                    Cycles
                  </NavLink>
                  <NavLink href={`${base}/team/${team.key}/workflow`}>
                    Workflow
                  </NavLink>
                  <NavLink href={`${base}/team/${team.key}/members`}>
                    Members
                  </NavLink>
                </div>
              ) : null}
            </div>
          ))}
        </nav>

        <SavedViews />

        {isGuest ? null : (
          <nav aria-label="Workspace" className="grid gap-0.5">
            <SectionLabel>Workspace</SectionLabel>
            <NavLink href={`${base}/settings/members`} icon={<UsersIcon />}>
              Members
            </NavLink>
            <NavLink href={`${base}/settings/labels`} icon={<TagIcon />}>
              Labels
            </NavLink>
            <NavLink
              href={`${base}/settings/fields`}
              icon={<SlidersHorizontalIcon />}
            >
              Custom fields
            </NavLink>
            <NavLink href={`${base}/settings/integrations`} icon={<PlugIcon />}>
              Integrations
            </NavLink>
            <NavLink href={`${base}/settings/import`} icon={<DownloadIcon />}>
              Import
            </NavLink>
            <NavLink href={`${base}/settings/agents`} icon={<BotIcon />}>
              Agents
            </NavLink>
            <NavLink href={`${base}/settings/api-keys`} icon={<KeyRoundIcon />}>
              API keys
            </NavLink>
            <NavLink href={`${base}/settings/webhooks`} icon={<WebhookIcon />}>
              Webhooks
            </NavLink>
            {isAdmin ? (
              <NavLink href={`${base}/settings/automations`} icon={<ZapIcon />}>
                Automations
              </NavLink>
            ) : null}
            {isAdmin ? (
              <NavLink href={`${base}/settings/sso`} icon={<ShieldCheckIcon />}>
                SSO
              </NavLink>
            ) : null}
            {isAdmin ? (
              <NavLink
                href={`${base}/settings/audit-log`}
                icon={<ScrollTextIcon />}
              >
                Audit log
              </NavLink>
            ) : null}
          </nav>
        )}
      </div>

      <div className="flex flex-col gap-1 px-2 pt-2 pb-3">
        <CycleCard team={activeTeam ?? teams[0]} />
      </div>
    </aside>
  );
}

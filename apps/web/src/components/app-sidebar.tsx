"use client";

import { useQuery } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@track0/ui/components/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@track0/ui/components/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@track0/ui/components/sheet";
import { cn } from "@track0/ui/lib/utils";
import {
  BotIcon,
  BoxIcon,
  ChartColumnIcon,
  ChartGanttIcon,
  ChevronRightIcon,
  ChevronsUpDownIcon,
  CircleUserIcon,
  DownloadIcon,
  InboxIcon,
  KeyRoundIcon,
  LayersIcon,
  LockIcon,
  LockKeyholeIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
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
  XIcon,
  ZapIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { useCreateIssue } from "@/components/create-issue-dialog";
import { CreateTeamDialog } from "@/components/create-team-dialog";
import { cycleTitle, daysLeft, useTeamCycles } from "@/lib/cycles";
import { useSidebarLayout } from "@/lib/sidebar-layout";
import { SIDEBAR_KEY_STEP, SIDEBAR_WIDTH } from "@/lib/sidebar-width";
import { useSignInMethods } from "@/lib/sign-in-methods";
import type { Team } from "@/lib/types";
import { OPEN_NAV_EVENT, useMediaQuery, VIEWPORT } from "@/lib/viewport";
import { useViews } from "@/lib/views";
import { useMyWorkspaces, useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

const WHITESPACE = /\s+/u;

function NavLink({
  href,
  icon,
  badge,
  exact,
  compact,
  children,
}: {
  href: string;
  icon?: React.ReactNode;
  /** A count shown at the right, such as unread notifications. */
  badge?: number;
  /** Active only on this exact page, not on the pages under it. */
  exact?: boolean;
  /** Icon only, for the collapsed sidebar; the label becomes its name and tooltip. */
  compact?: boolean;
  children: string;
}) {
  const pathname = usePathname();
  const active =
    pathname === href || (!exact && pathname.startsWith(`${href}/`));
  const hasBadge = badge !== undefined && badge > 0;
  if (compact) {
    return (
      <Link
        aria-current={active ? "page" : undefined}
        aria-label={hasBadge ? `${children}, ${badge} unread` : children}
        className={cn(
          "relative flex size-9 items-center justify-center rounded-md transition-colors [&_svg]:size-4",
          active
            ? "bg-background text-brand ring-border/60 shadow-xs ring-1"
            : "text-foreground/70 hover:bg-foreground/5 hover:text-foreground"
        )}
        // Built from route params, which typedRoutes can't check statically.
        href={{ pathname: href }}
        title={children}
      >
        {icon}
        {hasBadge ? (
          <span
            aria-hidden="true"
            className="bg-brand absolute top-1.5 right-1.5 size-2 rounded-full"
          />
        ) : null}
      </Link>
    );
  }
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
      {hasBadge ? (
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

const EXPANDED_TEAMS_KEY = "track0:sidebar-teams:";

/**
 * Which teams you've opened or shut in the sidebar, kept per workspace in
 * localStorage so they stay that way across visits.
 */
function useExpandedTeams(workspaceId: string) {
  const [expanded, setAll] = useState<Record<string, boolean>>({});
  const storageKey = `${EXPANDED_TEAMS_KEY}${workspaceId}`;

  // Read after mount, so the server render and the first client render match.
  useEffect(() => {
    try {
      const stored: unknown = JSON.parse(
        window.localStorage.getItem(storageKey) ?? "{}"
      );
      if (stored && typeof stored === "object" && !Array.isArray(stored)) {
        setAll(
          Object.fromEntries(
            Object.entries(stored).filter(
              (entry): entry is [string, boolean] =>
                typeof entry[1] === "boolean"
            )
          )
        );
      }
    } catch {
      // A bad or blocked entry just means every team starts at its default.
    }
  }, [storageKey]);

  const setExpanded = (teamId: string, open: boolean) => {
    setAll((current) => {
      const next = { ...current, [teamId]: open };
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // Storage is full or blocked: the choice lasts until the page reloads.
      }
      return next;
    });
  };

  return { expanded, setExpanded };
}

/** A team's name, which opens and shuts the list of its pages. */
function TeamSection({
  team,
  base,
  active,
  expanded,
  onExpandedChange,
}: {
  team: Team;
  base: string;
  /** One of the team's pages is open. */
  active: boolean;
  expanded: boolean;
  onExpandedChange: (open: boolean) => void;
}) {
  const teamBase = `${base}/team/${team.key}`;
  return (
    <Collapsible onOpenChange={onExpandedChange} open={expanded}>
      <CollapsibleTrigger
        className={cn(
          "group/team flex h-8 w-full items-center gap-2.5 rounded-md px-3 text-left text-sm transition-colors outline-none",
          "focus-visible:ring-ring/50 hover:bg-foreground/5 focus-visible:ring-3",
          active && !expanded
            ? "text-foreground font-medium"
            : "text-foreground/70 hover:text-foreground"
        )}
      >
        <span className="bg-muted text-muted-foreground inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded px-0.5 font-mono text-[9px] font-medium">
          {team.key.slice(0, 3)}
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="truncate">{team.name}</span>
          {team.private ? (
            <LockIcon
              aria-label="Private team"
              className="text-muted-foreground size-3 shrink-0"
            />
          ) : null}
        </span>
        <ChevronRightIcon
          aria-hidden
          className="text-muted-foreground size-3.5 shrink-0 transition-transform duration-150 group-data-panel-open/team:rotate-90 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="grid gap-0.5 pt-0.5 pl-6">
          <NavLink exact href={teamBase}>
            Issues
          </NavLink>
          {team.triageEnabled ? (
            <NavLink href={`${teamBase}/triage`}>Triage</NavLink>
          ) : null}
          <NavLink href={`${teamBase}/cycles`}>Cycles</NavLink>
          <NavLink href={`${teamBase}/workflow`}>Workflow</NavLink>
          <NavLink href={`${teamBase}/members`}>Members</NavLink>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The workspace's settings pages. Owners and admins also get automations,
 * security, SSO and the audit log.
 */
function WorkspaceSettingsNav({
  base,
  isAdmin,
  ssoOn,
}: {
  base: string;
  isAdmin: boolean;
  ssoOn: boolean;
}) {
  return (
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
        <NavLink href={`${base}/settings/security`} icon={<LockKeyholeIcon />}>
          Security
        </NavLink>
      ) : null}
      {isAdmin && ssoOn ? (
        <NavLink href={`${base}/settings/sso`} icon={<ShieldCheckIcon />}>
          SSO
        </NavLink>
      ) : null}
      {isAdmin ? (
        <NavLink href={`${base}/settings/audit-log`} icon={<ScrollTextIcon />}>
          Audit log
        </NavLink>
      ) : null}
    </nav>
  );
}

/**
 * The sidebar's right edge: drag it to resize, double-click to reset, or
 * focus it and use the arrow keys. A button, so keyboards and screen
 * readers reach it.
 */
function ResizeHandle({
  width,
  onResize,
  onDragging,
}: {
  width: number;
  onResize: (width: number) => void;
  onDragging: (dragging: boolean) => void;
}) {
  const onPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    const handle = event.currentTarget;
    const startX = event.clientX;
    const startWidth = width;
    handle.setPointerCapture(event.pointerId);
    onDragging(true);
    const move = (moved: PointerEvent) =>
      onResize(startWidth + moved.clientX - startX);
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      onDragging(false);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const step =
        event.key === "ArrowLeft" ? -SIDEBAR_KEY_STEP : SIDEBAR_KEY_STEP;
      onResize(width + step);
    }
  };
  return (
    <button
      aria-label={`Resize sidebar, ${width} pixels wide`}
      className="group/resize absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none outline-none"
      onDoubleClick={() => onResize(SIDEBAR_WIDTH.default)}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      title="Drag to resize. Double-click to reset."
      type="button"
    >
      <span
        aria-hidden="true"
        className="group-hover/resize:bg-border group-focus-visible/resize:bg-brand group-active/resize:bg-brand mx-auto block h-full w-0.5 rounded-full bg-transparent transition-colors"
      />
    </button>
  );
}

export function AppSidebar() {
  const { workspace, teams, me, members } = useWorkspace();
  const pathname = usePathname();
  const myRole = members.find((entry) => entry.id === me.id)?.role ?? "";
  // Guests see their teams' issues; projects and settings are for members.
  const isGuest = myRole.startsWith("guest");
  const isAdmin = myRole.startsWith("owner") || myRole.startsWith("admin");
  const ssoOn = useSignInMethods().data?.sso !== false;
  const unread = useQuery(
    orpc.notifications.unreadCount.queryOptions({
      input: { workspaceId: workspace.id },
    })
  );
  const { open: openCreateIssue } = useCreateIssue();
  const base = `/${workspace.slug}`;
  const activeTeam = teams.find((team) =>
    pathname.startsWith(`${base}/team/${team.key}`)
  );
  const { expanded: expandedTeams, setExpanded: setTeamExpanded } =
    useExpandedTeams(workspace.id);
  // A team you haven't opened or shut yourself is open while you're on its
  // pages, and shut otherwise.
  const teamExpanded = (team: Team) =>
    expandedTeams[team.id] ?? activeTeam?.id === team.id;
  const desktop = useMediaQuery(VIEWPORT.desktop);
  const tablet = useMediaQuery(VIEWPORT.tablet);
  // Below desktop width the full sidebar is a drawer over the page. It's
  // open for the page it was opened on, so going to another page shuts it.
  const [drawerPath, setDrawerPath] = useState<string | null>(null);
  const drawerOpen = !desktop && drawerPath === pathname;
  const openDrawer = useCallback(() => setDrawerPath(pathname), [pathname]);
  const closeDrawer = useCallback(() => setDrawerPath(null), []);
  const { layout, toggle, setWidth } = useSidebarLayout(
    desktop ? undefined : openDrawer
  );
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    document.addEventListener(OPEN_NAV_EVENT, openDrawer);
    return () => document.removeEventListener(OPEN_NAV_EVENT, openDrawer);
  }, [openDrawer]);

  // While dragging, the whole page shows the resize cursor and text isn't
  // selected as the pointer passes over it.
  useEffect(() => {
    if (!dragging) {
      return;
    }
    const { cursor, userSelect } = document.body.style;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = cursor;
      document.body.style.userSelect = userSelect;
    };
  }, [dragging]);

  const youLinks = [
    {
      href: `${base}/inbox`,
      icon: <InboxIcon />,
      label: "Inbox",
      badge: unread.data?.count,
    },
    { href: `${base}/my-issues`, icon: <CircleUserIcon />, label: "My issues" },
    ...(isGuest
      ? []
      : [
          { href: `${base}/projects`, icon: <BoxIcon />, label: "Projects" },
          {
            href: `${base}/roadmap`,
            icon: <ChartGanttIcon />,
            label: "Roadmap",
          },
          {
            href: `${base}/insights`,
            icon: <ChartColumnIcon />,
            label: "Insights",
          },
        ]),
  ];
  const openSearch = () => {
    closeDrawer();
    document.dispatchEvent(new CustomEvent("track0:command-menu"));
  };

  const openCreate = () => {
    closeDrawer();
    openCreateIssue();
  };

  // A strip of icons: the main pages stay one click away, and teams,
  // views and settings are in the full sidebar or Ctrl K.
  const strip = (onExpand: () => void) => (
    <aside
      className="text-foreground flex shrink-0 flex-col items-center gap-1 px-2 pt-2.5 pb-3"
      style={{ width: SIDEBAR_WIDTH.collapsed }}
    >
      <Button
        aria-label="Expand sidebar ([)"
        onClick={onExpand}
        size="icon-sm"
        title="Expand sidebar ([)"
        variant="ghost"
      >
        <PanelLeftOpenIcon />
      </Button>
      <Button
        aria-label="New issue (C)"
        onClick={openCreate}
        size="icon-sm"
        title="New issue (C)"
        variant="ghost"
      >
        <PenSquareIcon />
      </Button>
      <Button
        aria-label="Search (⌘K)"
        onClick={openSearch}
        size="icon-sm"
        title="Search (⌘K)"
        variant="ghost"
      >
        <SearchIcon />
      </Button>
      <nav aria-label="You" className="mt-3 grid gap-0.5">
        {youLinks.map((link) => (
          <NavLink
            badge={link.badge}
            compact
            href={link.href}
            icon={link.icon}
            key={link.href}
          >
            {link.label}
          </NavLink>
        ))}
      </nav>
    </aside>
  );

  const body = (
    <>
      <div className="flex min-h-0 flex-1 [scrollbar-width:none] flex-col gap-4 overflow-y-auto overscroll-y-contain px-2 py-3 [&::-webkit-scrollbar]:hidden">
        <button
          className="border-border/70 bg-background/60 text-muted-foreground hover:bg-background hover:text-foreground flex h-8 shrink-0 items-center gap-2.5 rounded-md border px-3 text-sm transition-colors"
          onClick={openSearch}
          type="button"
        >
          <SearchIcon className="size-4 shrink-0" />
          <span className="flex-1 text-left">Search</span>
          <kbd className="border-border bg-background rounded border px-1 font-sans text-[10px] leading-4">
            ⌘K
          </kbd>
        </button>

        <nav aria-label="You" className="grid gap-0.5">
          {youLinks.map((link) => (
            <NavLink
              badge={link.badge}
              href={link.href}
              icon={link.icon}
              key={link.href}
            >
              {link.label}
            </NavLink>
          ))}
        </nav>

        <nav aria-label="Teams" className="grid gap-0.5">
          <SectionLabel>
            Teams
            {isGuest ? null : <CreateTeamDialog />}
          </SectionLabel>
          {teams.map((team) => (
            <TeamSection
              active={activeTeam?.id === team.id}
              base={base}
              expanded={teamExpanded(team)}
              key={team.id}
              onExpandedChange={(open) => setTeamExpanded(team.id, open)}
              team={team}
            />
          ))}
        </nav>

        <SavedViews />

        {isGuest ? null : (
          <WorkspaceSettingsNav base={base} isAdmin={isAdmin} ssoOn={ssoOn} />
        )}
      </div>

      <div className="flex flex-col gap-1 px-2 pt-2 pb-3">
        <CycleCard team={activeTeam ?? teams[0]} />
      </div>
    </>
  );

  if (!desktop) {
    return (
      <>
        {tablet ? strip(openDrawer) : null}
        <Sheet
          onOpenChange={(open) => (open ? openDrawer() : closeDrawer())}
          open={drawerOpen}
        >
          <SheetContent
            // A link to the page you're already on doesn't change the
            // path, so any link shuts the drawer itself.
            onClick={(event) => {
              if (
                event.target instanceof Element &&
                event.target.closest("a[href]")
              ) {
                closeDrawer();
              }
            }}
          >
            <SheetTitle>Navigation</SheetTitle>
            <div className="flex items-center gap-1 px-2 pt-2.5 pb-1">
              <div className="min-w-0 flex-1">
                <WorkspaceMenu />
              </div>
              <Button
                aria-label="New issue (C)"
                onClick={openCreate}
                size="icon-sm"
                title="New issue (C)"
                variant="ghost"
              >
                <PenSquareIcon />
              </Button>
              <Button
                aria-label="Close navigation"
                onClick={closeDrawer}
                size="icon-sm"
                title="Close navigation"
                variant="ghost"
              >
                <XIcon />
              </Button>
            </div>
            {body}
          </SheetContent>
        </Sheet>
      </>
    );
  }

  if (layout.collapsed) {
    return strip(toggle);
  }

  return (
    <aside
      className={cn(
        "text-foreground relative flex shrink-0 flex-col",
        dragging ? "" : "transition-[width] duration-150"
      )}
      style={{ width: layout.width }}
    >
      <ResizeHandle
        onDragging={setDragging}
        onResize={setWidth}
        width={layout.width}
      />
      <div className="flex items-center gap-1 px-2 pt-2.5 pb-1">
        <div className="min-w-0 flex-1">
          <WorkspaceMenu />
        </div>
        <Button
          aria-label="New issue (C)"
          onClick={openCreate}
          size="icon-sm"
          title="New issue (C)"
          variant="ghost"
        >
          <PenSquareIcon />
        </Button>
        <Button
          aria-label="Collapse sidebar ([)"
          onClick={toggle}
          size="icon-sm"
          title="Collapse sidebar ([)"
          variant="ghost"
        >
          <PanelLeftCloseIcon />
        </Button>
      </div>
      {body}
    </aside>
  );
}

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
  HeartIcon,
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
import { useTheme } from "next-themes";

import { useCreateIssue } from "@/components/create-issue-dialog";
import { CreateTeamDialog } from "@/components/create-team-dialog";
import { authClient } from "@/lib/auth-client";
import { Avatar } from "@/lib/issue-meta";
import { SPONSOR_URL } from "@/lib/sponsor";
import { useViews } from "@/lib/views";
import { useMyWorkspaces, useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

function NavLink({
  href,
  icon,
  badge,
  children,
}: {
  href: string;
  icon?: React.ReactNode;
  /** A count shown at the right, such as unread notifications. */
  badge?: number;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const active = pathname === href || pathname.startsWith(`${href}/`);
  return (
    <Link
      aria-current={active ? "page" : undefined}
      className={cn(
        "hover:bg-sidebar-accent flex h-7 items-center gap-2 px-2 text-xs",
        active && "bg-sidebar-accent font-medium"
      )}
      // Built from route params, which typedRoutes can't check statically.
      href={{ pathname: href }}
    >
      {icon}
      <span className="truncate">{children}</span>
      {badge !== undefined && badge > 0 ? (
        <span className="bg-primary text-primary-foreground ml-auto min-w-4 px-1 text-center text-[10px] leading-4">
          {badge > 99 ? "99+" : String(badge)}
        </span>
      ) : null}
    </Link>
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
            className="w-full justify-between px-2 font-semibold"
            variant="ghost"
          />
        }
      >
        <span className="truncate">{workspace.name}</span>
        <ChevronsUpDownIcon className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-52">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
          {(workspaces.data ?? []).map((entry) => (
            <DropdownMenuItem
              key={entry.id}
              onClick={() => window.location.assign(`/${entry.slug}/my-issues`)}
            >
              {entry.name}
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

function AccountMenu() {
  const { me, members } = useWorkspace();
  const { resolvedTheme, setTheme } = useTheme();
  // Owners and admins are the ones who can decide to sponsor.
  const [role = ""] = (
    members.find((entry) => entry.id === me.id)?.role ?? ""
  ).split(",");
  const canSponsor = role === "owner" || role === "admin";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button className="w-full justify-start px-2" variant="ghost" />
        }
      >
        <Avatar name={me.name} />
        <span className="truncate">{me.name}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-48" side="top">
        <DropdownMenuItem
          onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
        >
          {resolvedTheme === "dark" ? "Light theme" : "Dark theme"}
        </DropdownMenuItem>
        {canSponsor ? (
          <DropdownMenuItem
            onClick={() => window.open(SPONSOR_URL, "_blank", "noopener")}
          >
            <HeartIcon className="text-pink-500" />
            Sponsor track0
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() =>
            authClient.signOut({
              fetchOptions: { onSuccess: () => window.location.assign("/") },
            })
          }
          variant="destructive"
        >
          Sign out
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
    <nav className="grid gap-0.5">
      <div className="text-muted-foreground px-2 text-[11px] font-medium">
        Views
      </div>
      {views.data.map((view) => (
        <NavLink
          href={`/${workspace.slug}/views/${view.id}`}
          icon={
            view.shared ? (
              <LayersIcon className="size-4" />
            ) : (
              <LockIcon className="size-4" />
            )
          }
          key={view.id}
        >
          {view.name}
        </NavLink>
      ))}
    </nav>
  );
}

export function AppSidebar() {
  const { workspace, teams, me, members } = useWorkspace();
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

  return (
    <aside className="bg-sidebar text-sidebar-foreground border-sidebar-border flex min-h-0 flex-col gap-4 border-r p-2">
      <div className="flex items-center gap-1">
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

      <button
        className="text-muted-foreground ring-sidebar-border hover:text-foreground flex h-7 items-center gap-2 px-2 text-xs ring-1"
        onClick={() =>
          document.dispatchEvent(new CustomEvent("track0:command-menu"))
        }
        type="button"
      >
        <SearchIcon className="size-3.5" />
        Search or jump to…
        <kbd className="ml-auto font-mono text-[10px]">⌘K</kbd>
      </button>

      <nav className="grid gap-0.5">
        <NavLink
          badge={unread.data?.count}
          href={`${base}/inbox`}
          icon={<InboxIcon className="size-4" />}
        >
          Inbox
        </NavLink>
        <NavLink
          href={`${base}/my-issues`}
          icon={<CircleUserIcon className="size-4" />}
        >
          My issues
        </NavLink>
        {isGuest ? null : (
          <NavLink
            href={`${base}/projects`}
            icon={<BoxIcon className="size-4" />}
          >
            Projects
          </NavLink>
        )}
        {isGuest ? null : (
          <NavLink
            href={`${base}/roadmap`}
            icon={<ChartGanttIcon className="size-4" />}
          >
            Roadmap
          </NavLink>
        )}
        {isGuest ? null : (
          <NavLink
            href={`${base}/insights`}
            icon={<ChartColumnIcon className="size-4" />}
          >
            Insights
          </NavLink>
        )}
      </nav>

      <nav className="grid gap-0.5">
        <div className="text-muted-foreground flex items-center justify-between px-2 text-[11px] font-medium">
          Teams
          {isGuest ? null : <CreateTeamDialog />}
        </div>
        {teams.map((team) => (
          <NavLink
            href={`${base}/team/${team.key}`}
            icon={
              <span className="bg-muted text-muted-foreground inline-flex h-4 min-w-6 items-center justify-center px-0.5 font-mono text-[9px]">
                {team.key}
              </span>
            }
            key={team.id}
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
        ))}
      </nav>

      <SavedViews />

      {isGuest ? null : (
        <nav className="grid gap-0.5">
          <div className="text-muted-foreground px-2 text-[11px] font-medium">
            Workspace
          </div>
          <NavLink
            href={`${base}/settings/members`}
            icon={<UsersIcon className="size-4" />}
          >
            Members
          </NavLink>
          <NavLink
            href={`${base}/settings/labels`}
            icon={<TagIcon className="size-4" />}
          >
            Labels
          </NavLink>
          <NavLink
            href={`${base}/settings/fields`}
            icon={<SlidersHorizontalIcon className="size-4" />}
          >
            Custom fields
          </NavLink>
          <NavLink
            href={`${base}/settings/integrations`}
            icon={<PlugIcon className="size-4" />}
          >
            Integrations
          </NavLink>
          <NavLink
            href={`${base}/settings/import`}
            icon={<DownloadIcon className="size-4" />}
          >
            Import
          </NavLink>
          <NavLink
            href={`${base}/settings/agents`}
            icon={<BotIcon className="size-4" />}
          >
            Agents
          </NavLink>
          <NavLink
            href={`${base}/settings/api-keys`}
            icon={<KeyRoundIcon className="size-4" />}
          >
            API keys
          </NavLink>
          <NavLink
            href={`${base}/settings/webhooks`}
            icon={<WebhookIcon className="size-4" />}
          >
            Webhooks
          </NavLink>
          {isAdmin ? (
            <NavLink
              href={`${base}/settings/automations`}
              icon={<ZapIcon className="size-4" />}
            >
              Automations
            </NavLink>
          ) : null}
          {isAdmin ? (
            <NavLink
              href={`${base}/settings/sso`}
              icon={<ShieldCheckIcon className="size-4" />}
            >
              SSO
            </NavLink>
          ) : null}
          {isAdmin ? (
            <NavLink
              href={`${base}/settings/audit-log`}
              icon={<ScrollTextIcon className="size-4" />}
            >
              Audit log
            </NavLink>
          ) : null}
        </nav>
      )}

      <div className="mt-auto">
        <AccountMenu />
      </div>
    </aside>
  );
}

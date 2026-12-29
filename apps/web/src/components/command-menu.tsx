"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@track0/ui/components/dialog";
import { Command } from "cmdk";
import {
  BoxIcon,
  ChartColumnIcon,
  ChartGanttIcon,
  CircleUserIcon,
  InboxIcon,
  MoonIcon,
  PanelLeftIcon,
  PenSquareIcon,
  SearchIcon,
  TagIcon,
  UserCogIcon,
  UsersIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { createContext, use, useEffect, useState } from "react";

import { useCreateIssue } from "@/components/create-issue-dialog";
import { Avatar, PRIORITIES, PriorityIcon, StateIcon } from "@/lib/issue-meta";
import { useUpdateIssue } from "@/lib/issue-mutations";
import { isTypingTarget } from "@/lib/keyboard";
import { TOGGLE_SIDEBAR_EVENT } from "@/lib/sidebar-width";
import type { Issue } from "@/lib/types";
import { useTeamStates, useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

type Mode = "root" | "status" | "assignee" | "priority";

interface CommandMenuContextValue {
  /** The issue a page is showing, so S / A / P act on it. */
  setCurrentIssue: (issue: Issue | null) => void;
}

const CommandMenuContext = createContext<CommandMenuContextValue | null>(null);

/** Call on a page that shows one issue to enable S / A / P for it. */
export function useCurrentIssue(issue: Issue | undefined) {
  const context = use(CommandMenuContext);
  useEffect(() => {
    context?.setCurrentIssue(issue ?? null);
    return () => context?.setCurrentIssue(null);
  }, [context, issue]);
}

const itemClass =
  "data-[selected=true]:bg-muted data-[selected=true]:text-foreground mx-1.5 flex h-9 cursor-default items-center gap-2.5 rounded-md px-2.5 text-sm outline-none";
const groupClass =
  "[&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group-heading]]:px-4 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium";

function IssueActions({
  issue,
  mode,
  onDone,
}: {
  issue: Issue;
  mode: Exclude<Mode, "root">;
  onDone: () => void;
}) {
  const { members } = useWorkspace();
  const states = useTeamStates(issue.teamId);
  const update = useUpdateIssue();

  if (mode === "status") {
    return (
      <Command.Group
        className={groupClass}
        heading={`Status of ${issue.identifier}`}
      >
        {(states.data ?? []).map((state) => (
          <Command.Item
            className={itemClass}
            key={state.id}
            onSelect={() => {
              update.mutate({
                input: { issueId: issue.id, stateId: state.id },
                optimistic: {
                  stateName: state.name,
                  stateCategory: state.category,
                },
              });
              onDone();
            }}
            value={state.name}
          >
            <StateIcon category={state.category} color={state.color} />
            {state.name}
          </Command.Item>
        ))}
      </Command.Group>
    );
  }
  if (mode === "priority") {
    return (
      <Command.Group
        className={groupClass}
        heading={`Priority of ${issue.identifier}`}
      >
        {PRIORITIES.map((entry) => (
          <Command.Item
            className={itemClass}
            key={entry.value}
            onSelect={() => {
              update.mutate({
                input: { issueId: issue.id, priority: entry.value },
              });
              onDone();
            }}
            value={entry.label}
          >
            <PriorityIcon priority={entry.value} />
            {entry.label}
          </Command.Item>
        ))}
      </Command.Group>
    );
  }
  return (
    <Command.Group
      className={groupClass}
      heading={`Assign ${issue.identifier}`}
    >
      <Command.Item
        className={itemClass}
        onSelect={() => {
          update.mutate({ input: { issueId: issue.id, assigneeId: null } });
          onDone();
        }}
        value="Unassigned"
      >
        <CircleUserIcon className="text-muted-foreground size-4" />
        Unassigned
      </Command.Item>
      {members.map((member) => (
        <Command.Item
          className={itemClass}
          key={member.id}
          onSelect={() => {
            update.mutate({
              input: { issueId: issue.id, assigneeId: member.id },
            });
            onDone();
          }}
          value={`${member.name} ${member.email}`}
        >
          <Avatar image={member.image} name={member.name} />
          {member.name}
        </Command.Item>
      ))}
    </Command.Group>
  );
}

const SEARCH_DELAY_MS = 150;

/** The search text, once typing pauses, so each keystroke isn't a request. */
function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

function RootCommands({
  currentIssue,
  search,
  onMode,
  onDone,
}: {
  currentIssue: Issue | null;
  search: string;
  onMode: (mode: Mode) => void;
  onDone: () => void;
}) {
  const router = useRouter();
  const { workspace, teams, me, members } = useWorkspace();
  const { open: openCreateIssue } = useCreateIssue();
  const myRole = members.find((entry) => entry.id === me.id)?.role ?? "";
  // As in the sidebar: projects, the roadmap, insights and workspace
  // settings are for members, not guests.
  const isGuest = myRole.startsWith("guest");
  const { resolvedTheme, setTheme } = useTheme();
  const query = useSettled(search.trim());
  const issues = useQuery({
    ...orpc.issues.search.queryOptions({
      input: { workspaceId: workspace.id, query, limit: 20 },
    }),
    enabled: query.length > 0,
    placeholderData: keepPreviousData,
  });
  const go = (path: string) => {
    onDone();
    router.push(`/${workspace.slug}${path}`);
  };

  return (
    <>
      {currentIssue ? (
        <Command.Group className={groupClass} heading={currentIssue.identifier}>
          <Command.Item className={itemClass} onSelect={() => onMode("status")}>
            <StateIcon category={currentIssue.stateCategory} /> Change status…
            <kbd className="text-muted-foreground bg-muted ml-auto rounded px-1.5 font-mono text-[11px]">
              S
            </kbd>
          </Command.Item>
          <Command.Item
            className={itemClass}
            onSelect={() => onMode("assignee")}
          >
            <CircleUserIcon className="size-4" /> Assign to…
            <kbd className="text-muted-foreground bg-muted ml-auto rounded px-1.5 font-mono text-[11px]">
              A
            </kbd>
          </Command.Item>
          <Command.Item
            className={itemClass}
            onSelect={() => onMode("priority")}
          >
            <PriorityIcon priority={currentIssue.priority} /> Set priority…
            <kbd className="text-muted-foreground bg-muted ml-auto rounded px-1.5 font-mono text-[11px]">
              P
            </kbd>
          </Command.Item>
        </Command.Group>
      ) : null}
      <Command.Group className={groupClass} heading="Actions">
        <Command.Item
          className={itemClass}
          onSelect={() => {
            onDone();
            openCreateIssue();
          }}
        >
          <PenSquareIcon className="size-4" /> New issue
          <kbd className="text-muted-foreground bg-muted ml-auto rounded px-1.5 font-mono text-[11px]">
            C
          </kbd>
        </Command.Item>
        <Command.Item
          className={itemClass}
          onSelect={() => {
            setTheme(resolvedTheme === "dark" ? "light" : "dark");
            onDone();
          }}
        >
          <MoonIcon className="size-4" /> Toggle dark theme
        </Command.Item>
        <Command.Item
          className={itemClass}
          onSelect={() => {
            document.dispatchEvent(new CustomEvent(TOGGLE_SIDEBAR_EVENT));
            onDone();
          }}
        >
          <PanelLeftIcon className="size-4" /> Toggle sidebar
          <kbd className="text-muted-foreground bg-muted ml-auto rounded px-1.5 font-mono text-[11px]">
            [
          </kbd>
        </Command.Item>
      </Command.Group>
      <Command.Group className={groupClass} heading="Go to">
        <Command.Item className={itemClass} onSelect={() => go("/inbox")}>
          <InboxIcon className="size-4" /> Inbox
        </Command.Item>
        <Command.Item className={itemClass} onSelect={() => go("/my-issues")}>
          <CircleUserIcon className="size-4" /> My issues
        </Command.Item>
        {isGuest ? null : (
          <>
            <Command.Item
              className={itemClass}
              onSelect={() => go("/projects")}
            >
              <BoxIcon className="size-4" /> Projects
            </Command.Item>
            <Command.Item className={itemClass} onSelect={() => go("/roadmap")}>
              <ChartGanttIcon className="size-4" /> Roadmap
            </Command.Item>
            <Command.Item
              className={itemClass}
              onSelect={() => go("/insights")}
            >
              <ChartColumnIcon className="size-4" /> Insights
            </Command.Item>
          </>
        )}
        {teams.map((team) => (
          <Command.Item
            className={itemClass}
            key={team.id}
            onSelect={() => go(`/team/${team.key}`)}
            value={`team ${team.name} ${team.key}`}
          >
            <span className="bg-muted inline-flex h-5 min-w-7 items-center justify-center rounded px-1 text-[10px] font-medium">
              {team.key}
            </span>
            {team.name}
          </Command.Item>
        ))}
        {isGuest ? null : (
          <>
            <Command.Item
              className={itemClass}
              onSelect={() => go("/settings/members")}
            >
              <UsersIcon className="size-4" /> Members
            </Command.Item>
            <Command.Item
              className={itemClass}
              onSelect={() => go("/settings/labels")}
            >
              <TagIcon className="size-4" /> Labels
            </Command.Item>
          </>
        )}
        <Command.Item
          className={itemClass}
          keywords={["passkey", "sessions", "profile", "sign out"]}
          onSelect={() => go("/settings/account")}
        >
          <UserCogIcon className="size-4" /> Account settings
        </Command.Item>
      </Command.Group>
      {query ? (
        <Command.Group className={groupClass} heading="Issues">
          {(issues.data ?? []).map((issue) => (
            <Command.Item
              className={itemClass}
              key={issue.id}
              // The server already matched these; keep cmdk from hiding them.
              keywords={[search]}
              onSelect={() => go(`/issue/${issue.identifier}`)}
              value={`${issue.identifier} ${issue.title}`}
            >
              <StateIcon category={issue.stateCategory} />
              <span className="text-muted-foreground w-16 shrink-0 text-xs font-medium tabular-nums">
                {issue.identifier}
              </span>
              <span className="truncate">{issue.title}</span>
            </Command.Item>
          ))}
          <Command.Item
            className={itemClass}
            keywords={[search]}
            onSelect={() => go(`/search?q=${encodeURIComponent(query)}`)}
            value={`search all ${query}`}
          >
            <SearchIcon className="size-4" /> Search all issues for “{query}”
          </Command.Item>
        </Command.Group>
      ) : null}
    </>
  );
}

export function CommandMenuProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("root");
  const [search, setSearch] = useState("");
  const [currentIssue, setCurrentIssue] = useState<Issue | null>(null);

  const close = () => setOpen(false);

  useEffect(() => {
    const show = (next: Mode) => {
      setMode(next);
      setSearch("");
      setOpen(true);
    };
    const onToggle = () => show("root");
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        show("root");
        return;
      }
      if (
        !currentIssue ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isTypingTarget(event.target)
      ) {
        return;
      }
      const shortcut: Record<string, Mode> = {
        s: "status",
        a: "assignee",
        p: "priority",
      };
      const target = shortcut[event.key];
      if (target) {
        event.preventDefault();
        show(target);
      }
    }
    document.addEventListener("track0:command-menu", onToggle);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("track0:command-menu", onToggle);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [currentIssue]);

  return (
    <CommandMenuContext value={{ setCurrentIssue }}>
      {children}
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent
          className="max-w-xl gap-0 overflow-hidden p-0"
          showClose={false}
        >
          <DialogTitle className="sr-only">Command menu</DialogTitle>
          <Command
            loop
            onKeyDown={(event) => {
              // Backspace on an empty search goes back to the main list.
              if (event.key === "Backspace" && !search && mode !== "root") {
                event.preventDefault();
                setMode("root");
              }
            }}
          >
            <Command.Input
              autoFocus
              className="placeholder:text-muted-foreground h-12 w-full border-b bg-transparent px-4 text-sm outline-none"
              onValueChange={setSearch}
              placeholder={
                mode === "root" ? "Type a command or search issues…" : "Filter…"
              }
              value={search}
            />
            <Command.List className="max-h-96 overflow-y-auto py-1.5">
              <Command.Empty className="text-muted-foreground px-3 py-6 text-center text-sm">
                Nothing found.
              </Command.Empty>
              {mode === "root" || !currentIssue ? (
                <RootCommands
                  currentIssue={currentIssue}
                  onDone={close}
                  onMode={(next) => {
                    setMode(next);
                    setSearch("");
                  }}
                  search={search}
                />
              ) : (
                <IssueActions issue={currentIssue} mode={mode} onDone={close} />
              )}
            </Command.List>
          </Command>
        </DialogContent>
      </Dialog>
    </CommandMenuContext>
  );
}

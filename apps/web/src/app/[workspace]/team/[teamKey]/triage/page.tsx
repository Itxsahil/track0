"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@track0/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@track0/ui/components/dropdown-menu";
import { Textarea } from "@track0/ui/components/textarea";
import {
  AlarmClockOffIcon,
  CheckIcon,
  ChevronDownIcon,
  InboxIcon,
  XIcon,
} from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { IssueLink } from "@/components/issue-row";
import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { SlaBadge } from "@/components/sla-badge";
import { TeamTabs } from "@/components/team-tabs";
import { Avatar, PriorityIcon, StateIcon } from "@/lib/issue-meta";
import { shortDuration } from "@/lib/sla";
import type { Issue, Team } from "@/lib/types";
import { useTeamStates, useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

const DAY = 24 * 60 * 60 * 1000;
const DAY_FORMAT = new Intl.DateTimeFormat("en", {
  weekday: "short",
  month: "short",
  day: "numeric",
});

/** Tomorrow, in 3 days, next Monday: each at 9:00 local time. */
function snoozeOptions(now = new Date()) {
  const at9 = (days: number) => {
    const date = new Date(now.getTime() + days * DAY);
    date.setHours(9, 0, 0, 0);
    return date;
  };
  const toMonday = (8 - now.getDay()) % 7 || 7;
  return [
    { label: "Tomorrow", until: at9(1) },
    { label: "In 3 days", until: at9(3) },
    { label: "Next week", until: at9(toMonday) },
  ];
}

function useRefresh() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: orpc.triage.key() });
    queryClient.invalidateQueries({ queryKey: orpc.issues.key() });
  };
}

function DeclineDialog({
  issue,
  onClose,
}: {
  issue: Issue;
  onClose: () => void;
}) {
  const { workspace } = useWorkspace();
  const refresh = useRefresh();
  const [reason, setReason] = useState("");
  const decline = useMutation({
    mutationFn: () =>
      client.triage.decline({
        workspaceId: workspace.id,
        issueId: issue.id,
        reason: reason.trim() || undefined,
      }),
    onSuccess: () => {
      refresh();
      toast.success(`${issue.identifier} declined`);
      onClose();
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <Dialog onOpenChange={(open) => (open ? null : onClose())} open>
      <DialogContent className="max-w-md">
        <DialogTitle>Decline {issue.identifier}?</DialogTitle>
        <DialogDescription>
          It moves to Canceled. A reason is added as a comment, so whoever filed
          it can see why.
        </DialogDescription>
        <Textarea
          aria-label="Reason"
          className="min-h-20"
          onChange={(event) => setReason(event.target.value)}
          placeholder="Reason (optional), such as: works as intended"
          value={reason}
        />
        <DialogFooter>
          <Button onClick={onClose} variant="ghost">
            Keep it
          </Button>
          <Button
            disabled={decline.isPending}
            onClick={() => decline.mutate()}
            variant="destructive"
          >
            Decline
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TriageRow({ issue, team }: { issue: Issue; team: Team }) {
  const { workspace, members } = useWorkspace();
  const states = useTeamStates(team.id);
  const refresh = useRefresh();
  const [declining, setDeclining] = useState(false);
  const creator = members.find((member) => member.id === issue.creatorId);
  const snoozed =
    issue.snoozedUntil !== null &&
    new Date(issue.snoozedUntil).getTime() > Date.now();

  const accept = useMutation({
    mutationFn: (stateId?: string) =>
      client.triage.accept({
        workspaceId: workspace.id,
        issueId: issue.id,
        stateId,
      }),
    onSuccess: (result) => {
      refresh();
      toast.success(`${issue.identifier} accepted into ${result.stateName}`);
    },
    onError: (error) => toast.error(error.message),
  });
  const snooze = useMutation({
    mutationFn: (until: Date | null) =>
      client.triage.snooze({
        workspaceId: workspace.id,
        issueId: issue.id,
        until,
      }),
    onSuccess: (_, until) => {
      refresh();
      toast.success(
        until
          ? `${issue.identifier} snoozed until ${DAY_FORMAT.format(until)}`
          : `${issue.identifier} is back in the queue`
      );
    },
    onError: (error) => toast.error(error.message),
  });
  const targets = (states.data ?? []).filter(
    (state) => state.category !== "completed" && state.category !== "canceled"
  );

  return (
    <li className="group hover:bg-muted/40 relative flex items-center gap-3 border-b px-4 py-2.5 text-sm">
      <PriorityIcon priority={issue.priority} />
      <span className="text-muted-foreground w-16 shrink-0 font-mono text-xs">
        {issue.identifier}
      </span>
      <div className="grid min-w-0 flex-1 gap-0.5">
        <IssueLink className="min-w-0" issue={issue} />
        <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
          <Avatar className="size-4 text-[8px]" name={creator?.name} />
          {creator?.name ?? "Someone"}
          {creator?.isAgent ? " (agent)" : ""} · filed{" "}
          {shortDuration(Date.now() - new Date(issue.createdAt).getTime())} ago
          {snoozed && issue.snoozedUntil
            ? ` · snoozed until ${DAY_FORMAT.format(new Date(issue.snoozedUntil))}`
            : ""}
        </span>
      </div>
      <SlaBadge issue={issue} />
      <div className="relative z-10 flex shrink-0 items-center">
        <Button
          disabled={accept.isPending}
          onClick={() => accept.mutate(undefined)}
          size="sm"
          variant="outline"
        >
          <CheckIcon /> Accept
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={`Accept ${issue.identifier} into a status`}
                className="-ml-px"
                size="icon-sm"
                variant="outline"
              />
            }
          >
            <ChevronDownIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-44">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Accept into</DropdownMenuLabel>
              {targets.map((state) => (
                <DropdownMenuItem
                  key={state.id}
                  onClick={() => accept.mutate(state.id)}
                >
                  <StateIcon category={state.category} color={state.color} />
                  {state.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button className="ml-1" size="sm" variant="ghost" />}
          >
            {snoozed ? "Snoozed" : "Snooze"}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-48">
            <DropdownMenuGroup>
              {snoozeOptions().map((option) => (
                <DropdownMenuItem
                  key={option.label}
                  onClick={() => snooze.mutate(option.until)}
                >
                  {option.label}
                  <span className="text-muted-foreground ml-auto text-xs">
                    {DAY_FORMAT.format(option.until)}
                  </span>
                </DropdownMenuItem>
              ))}
              {snoozed ? (
                <DropdownMenuItem onClick={() => snooze.mutate(null)}>
                  <AlarmClockOffIcon /> Back to the queue now
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          aria-label={`Decline ${issue.identifier}`}
          onClick={() => setDeclining(true)}
          size="sm"
          variant="ghost"
        >
          <XIcon /> Decline
        </Button>
      </div>
      {declining ? (
        <DeclineDialog issue={issue} onClose={() => setDeclining(false)} />
      ) : null}
    </li>
  );
}

function TriageQueue({ team }: { team: Team }) {
  const { workspace } = useWorkspace();
  const [showSnoozed, setShowSnoozed] = useState(false);
  const queue = useQuery(
    orpc.triage.list.queryOptions({
      input: {
        workspaceId: workspace.id,
        teamId: team.id,
        includeSnoozed: true,
      },
    })
  );
  if (!queue.data) {
    return queue.error ? (
      <p className="p-8 text-sm">{queue.error.message}</p>
    ) : (
      <Loader />
    );
  }
  const now = Date.now();
  const isSnoozed = (issue: Issue) =>
    issue.snoozedUntil !== null && new Date(issue.snoozedUntil).getTime() > now;
  const waiting = queue.data.filter((issue) => !isSnoozed(issue));
  const snoozed = queue.data.filter(isSnoozed);
  return (
    <div className="grid">
      <p className="text-muted-foreground border-b px-4 py-2 text-xs">
        Oldest first. Accept puts an issue on the team's board; decline cancels
        it with a reason; snooze hides it until a day you pick. Marking it a
        duplicate on the issue page takes it out of triage too.
      </p>
      {waiting.length === 0 ? (
        <div className="text-muted-foreground grid justify-items-center gap-2 p-12 text-sm">
          <InboxIcon className="size-6" />
          Nothing waiting. New issues filed without a status, or by guests and
          agents, show up here.
        </div>
      ) : (
        <ul>
          {waiting.map((issue) => (
            <TriageRow issue={issue} key={issue.id} team={team} />
          ))}
        </ul>
      )}
      {snoozed.length > 0 ? (
        <div className="grid">
          <button
            className="text-muted-foreground hover:text-foreground flex items-center gap-1 border-b px-4 py-2 text-left text-xs"
            onClick={() => setShowSnoozed((value) => !value)}
            type="button"
          >
            <ChevronDownIcon
              className={showSnoozed ? "size-3.5" : "size-3.5 -rotate-90"}
            />
            Snoozed ({snoozed.length})
          </button>
          {showSnoozed ? (
            <ul className="opacity-80">
              {snoozed.map((issue) => (
                <TriageRow issue={issue} key={issue.id} team={team} />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default function TeamTriagePage() {
  const { teamKey } = useParams<{ teamKey: string }>();
  const { workspace, teams, ready, me, members } = useWorkspace();
  const team = teams.find((entry) => entry.key === teamKey.toUpperCase());
  const role = members.find((entry) => entry.id === me.id)?.role ?? "";
  if (!ready) {
    return <Loader />;
  }
  if (!team) {
    return (
      <p className="p-8 text-sm">There's no team with the key {teamKey}.</p>
    );
  }
  let body: React.ReactNode;
  if (role.startsWith("guest")) {
    body = (
      <p className="p-8 text-sm">
        Issues you file wait here for the team to look at.
      </p>
    );
  } else if (team.triageEnabled) {
    body = <TriageQueue team={team} />;
  } else {
    body = (
      <p className="text-muted-foreground p-8 text-sm">
        {team.name} doesn't use triage. Owners and admins can turn it on in{" "}
        <Link
          className="text-foreground underline"
          href={{ pathname: `/${workspace.slug}/team/${team.key}/workflow` }}
        >
          Workflow
        </Link>
        .
      </p>
    );
  }
  return (
    <div className="flex h-full flex-col">
      <PageHeader title={<TeamTabs active="triage" team={team} />} />
      <div className="min-h-0 flex-1 overflow-y-auto">{body}</div>
    </div>
  );
}

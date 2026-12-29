"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { ZapIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Markdown } from "@/components/markdown";
import { RichTextEditor } from "@/components/rich-text-editor";
import { cycleTitle, useTeamCycles } from "@/lib/cycles";
import { Avatar, priorityLabel } from "@/lib/issue-meta";
import { useProjects } from "@/lib/projects";
import type { Comment, Issue, IssueActivity } from "@/lib/types";
import { useTeamStates, useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

const TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function idList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

const DAY_FORMAT = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
});

/** Who to name when an event has no actor: track0 itself, or a deleted user. */
function actorFallback(event: IssueActivity): string {
  if (event.data.pullRequest || event.type === "pull_request_linked") {
    return "GitHub";
  }
  if (typeof event.data.automationName === "string") {
    return `Automation “${event.data.automationName}”`;
  }
  return event.data.rollover || event.type.startsWith("sla_")
    ? "track0"
    : "Someone";
}

function describeCycleChange(
  event: IssueActivity,
  cycleName: (id: unknown) => string
): string {
  const { from, to, rollover } = event.data;
  if (rollover) {
    return to
      ? `moved it to ${cycleName(to)} when ${cycleName(from)} ended`
      : `took it out of ${cycleName(from)} when the cycle ended`;
  }
  return to
    ? `added it to ${cycleName(to)}`
    : `removed it from ${cycleName(from)}`;
}

const RELATION_PHRASES: Record<string, string> = {
  blocks: "as blocking another issue",
  blocked_by: "as blocked by another issue",
  duplicate_of: "as a duplicate of another issue",
  duplicated_by: "as duplicated by another issue",
  related: "as related to another issue",
};

function describeRelationChange(event: IssueActivity): string {
  const phrase =
    RELATION_PHRASES[String(event.data.kind)] ?? "as related to another issue";
  return event.type === "relation_added"
    ? `marked it ${phrase}`
    : `removed a link that marked it ${phrase}`;
}

/** Events whose sentence needs no names looked up. */
function describeSimpleEvent(event: IssueActivity): string {
  const { to } = event.data;
  switch (event.type) {
    case "created":
      return "created the issue";
    case "priority_changed":
      return `set priority to ${priorityLabel(Number(to))}`;
    case "title_changed":
      return `renamed it to "${String(to)}"`;
    case "description_changed":
      return "edited the description";
    case "due_date_changed":
      return to ? `set the due date to ${String(to)}` : "removed the due date";
    case "parent_changed":
      return to ? "made it a sub-issue" : "removed its parent issue";
    case "milestone_changed":
      return to ? "changed its milestone" : "removed its milestone";
    case "imported":
      return `imported it from ${event.data.source === "jira" ? "Jira" : "Linear"} (${String(event.data.identifier)})`;
    case "pull_request_linked":
      return `linked pull request ${String(event.data.repository)}#${String(event.data.number)}`;
    case "relation_added":
    case "relation_removed":
      return describeRelationChange(event);
    case "archived":
      return "archived the issue";
    case "unarchived":
      return "restored the issue";
    case "sla_at_risk":
      return "warned that its SLA deadline is close";
    case "sla_breached":
      return "flagged that it missed its SLA deadline";
    case "triage_accepted":
      return "accepted it from triage";
    case "triage_declined":
      return "declined it in triage";
    case "triage_snoozed":
      return `snoozed it in triage until ${DAY_FORMAT.format(new Date(String(event.data.until)))}`;
    case "triage_unsnoozed":
      return "brought it back to the triage queue";
    default:
      return event.type.replaceAll("_", " ");
  }
}

/** Turns a stored event into a sentence, using names instead of ids. */
function useDescribeEvent(issue: Issue) {
  const { members, labels } = useWorkspace();
  const states = useTeamStates(issue.teamId);
  const cycles = useTeamCycles(issue.teamId);
  const projects = useProjects();
  const projectName = (id: unknown) =>
    projects.data?.find((project) => project.id === id)?.name ??
    "a deleted project";
  const cycleName = (id: unknown) => {
    const found = cycles.data?.find((cycle) => cycle.id === id);
    return found ? cycleTitle(found) : "a deleted cycle";
  };
  /** A deleted state's name is kept in the event as a fallback. */
  const stateName = (id: unknown, savedName?: unknown) =>
    states.data?.find((state) => state.id === id)?.name ??
    (typeof savedName === "string" ? savedName : "another state");
  const memberName = (id: unknown) =>
    id
      ? (members.find((member) => member.id === id)?.name ?? "someone")
      : "nobody";
  const labelNames = (ids: string[]) =>
    ids
      .map(
        (id) =>
          labels.find((label) => label.id === id)?.name ?? "a deleted label"
      )
      .join(", ");

  return (event: IssueActivity): string => {
    const { from, to } = event.data;
    switch (event.type) {
      case "state_changed":
        return `changed status from ${stateName(from, event.data.fromName)} to ${stateName(to)}`;
      case "assignee_changed":
        return to ? `assigned it to ${memberName(to)}` : "removed the assignee";
      case "labels_changed": {
        const added = idList(event.data.added);
        const removed = idList(event.data.removed);
        return [
          added.length > 0 && `added ${labelNames(added)}`,
          removed.length > 0 && `removed ${labelNames(removed)}`,
        ]
          .filter(Boolean)
          .join(" and ");
      }
      case "cycle_changed":
        return describeCycleChange(event, cycleName);
      case "project_changed":
        return to
          ? `added it to ${projectName(to)}`
          : `removed it from ${projectName(from)}`;
      case "field_changed": {
        const field = String(event.data.fieldName ?? "a field");
        const label = event.data.toLabel;
        return typeof label === "string"
          ? `set ${field} to ${label}`
          : `cleared ${field}`;
      }
      default:
        return describeSimpleEvent(event);
    }
  };
}

function CommentItem({ comment }: { comment: Comment }) {
  const { workspace, me } = useWorkspace();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(comment.body);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: orpc.comments.key() });
  const save = useMutation({
    mutationFn: () =>
      client.comments.update({
        workspaceId: workspace.id,
        commentId: comment.id,
        body,
      }),
    onSuccess: () => {
      setEditing(false);
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: () =>
      client.comments.delete({
        workspaceId: workspace.id,
        commentId: comment.id,
      }),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message),
  });
  const mine = comment.author?.id === me.id;

  return (
    <article className="ring-foreground/10 grid gap-2 rounded-lg p-3 ring-1">
      <header className="flex items-center gap-2 text-xs">
        {comment.automationName ? (
          <span className="bg-muted inline-flex size-5 items-center justify-center rounded-full">
            <ZapIcon aria-hidden="true" className="size-3" />
          </span>
        ) : (
          <Avatar image={comment.author?.image} name={comment.author?.name} />
        )}
        <span className="font-medium">
          {comment.automationName
            ? `Automation “${comment.automationName}”`
            : (comment.author?.name ?? "Deleted user")}
        </span>
        <time
          className="text-muted-foreground"
          dateTime={comment.createdAt.toISOString()}
        >
          {TIME_FORMAT.format(comment.createdAt)}
        </time>
        {mine && !editing && (
          <span className="ml-auto flex gap-1">
            <Button onClick={() => setEditing(true)} size="xs" variant="ghost">
              Edit
            </Button>
            <Button onClick={() => remove.mutate()} size="xs" variant="ghost">
              Delete
            </Button>
          </span>
        )}
      </header>
      {editing ? (
        <div className="grid grid-cols-1 gap-2">
          <RichTextEditor
            ariaLabel="Edit comment"
            autoFocus
            onCancel={() => {
              setBody(comment.body);
              setEditing(false);
            }}
            onChange={setBody}
            onSubmit={() => {
              if (body.trim() && !save.isPending) {
                save.mutate();
              }
            }}
            placeholder="Edit the comment…"
            value={comment.body}
          />
          <div className="flex justify-end gap-2">
            <Button
              onClick={() => {
                setBody(comment.body);
                setEditing(false);
              }}
              size="sm"
              variant="ghost"
            >
              Cancel
            </Button>
            <Button
              disabled={!body.trim() || save.isPending}
              onClick={() => save.mutate()}
              size="sm"
            >
              Save
            </Button>
          </div>
        </div>
      ) : (
        <Markdown>{comment.body}</Markdown>
      )}
    </article>
  );
}

function CommentComposer({ issue }: { issue: Issue }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [body, setBody] = useState("");
  // A new key clears the editor after a comment is sent.
  const [editorKey, setEditorKey] = useState(0);
  const send = useMutation({
    mutationFn: () =>
      client.comments.create({
        workspaceId: workspace.id,
        issueId: issue.id,
        body,
      }),
    onSuccess: () => {
      setBody("");
      setEditorKey((key) => key + 1);
      queryClient.invalidateQueries({ queryKey: orpc.comments.key() });
    },
    onError: (error) => toast.error(error.message),
  });
  const submit = () => {
    if (body.trim() && !send.isPending) {
      send.mutate();
    }
  };
  return (
    <form
      className="grid grid-cols-1 gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <RichTextEditor
        ariaLabel="Write a comment"
        key={editorKey}
        onChange={setBody}
        onSubmit={submit}
        placeholder="Leave a comment…"
        value=""
      />
      <div className="flex items-center justify-end">
        <span className="text-muted-foreground mr-auto text-xs">
          ⌘/Ctrl + Enter to send
        </span>
        <Button
          disabled={!body.trim() || send.isPending}
          size="sm"
          type="submit"
        >
          Comment
        </Button>
      </div>
    </form>
  );
}

export function IssueActivityFeed({ issue }: { issue: Issue }) {
  const { workspace } = useWorkspace();
  const input = { workspaceId: workspace.id, issueId: issue.id };
  const activity = useQuery(orpc.issues.activity.queryOptions({ input }));
  const comments = useQuery(orpc.comments.list.queryOptions({ input }));
  const describe = useDescribeEvent(issue);

  const items = [
    ...(activity.data ?? []).map((event) => ({
      kind: "event" as const,
      at: event.createdAt,
      event,
    })),
    ...(comments.data ?? []).map((comment) => ({
      kind: "comment" as const,
      at: comment.createdAt,
      comment,
    })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());

  return (
    <section className="grid grid-cols-1 gap-3">
      <h2 className="text-sm font-medium">Activity</h2>
      <ol className="grid grid-cols-1 gap-3">
        {items.map((item) =>
          item.kind === "comment" ? (
            <li key={item.comment.id}>
              <CommentItem comment={item.comment} />
            </li>
          ) : (
            <li
              className="text-muted-foreground flex items-center gap-2 px-1 text-xs"
              key={item.event.id}
            >
              {!item.event.actor &&
              typeof item.event.data.automationName === "string" ? (
                <span className="bg-muted inline-flex size-4 items-center justify-center rounded-full">
                  <ZapIcon aria-hidden="true" className="size-2.5" />
                </span>
              ) : (
                <Avatar
                  className="size-4"
                  image={item.event.actor?.image}
                  name={item.event.actor?.name ?? actorFallback(item.event)}
                />
              )}
              <span>
                <span className="text-foreground">
                  {item.event.actor?.name ?? actorFallback(item.event)}
                </span>{" "}
                {describe(item.event)}
              </span>
              <time dateTime={item.at.toISOString()}>
                · {TIME_FORMAT.format(item.at)}
              </time>
            </li>
          )
        )}
      </ol>
      <CommentComposer issue={issue} />
    </section>
  );
}

"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { cn } from "@track0/ui/lib/utils";
import {
  AlarmClockIcon,
  CheckCheckIcon,
  InboxIcon,
  MailIcon,
  UserIcon,
  ZapIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { Avatar } from "@/lib/issue-meta";
import type { Notification } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

const TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const DIGEST_OPTIONS = [
  { value: "daily", label: "Email: daily digest" },
  { value: "hourly", label: "Email: hourly digest" },
  { value: "off", label: "Email: off" },
] as const;

type DigestValue = (typeof DIGEST_OPTIONS)[number]["value"];

/**
 * Who a notification is from: a person's avatar, or for track0's own
 * notifications an icon of what sent it (an automation, an SLA timer, or
 * someone whose account is gone).
 */
function ActorAvatar({ item }: { item: Notification }) {
  if (item.actor) {
    return <Avatar image={item.actor.image} name={item.actor.name} />;
  }
  let Icon = UserIcon;
  let label = "Someone who has left";
  if (typeof item.data?.automationName === "string") {
    Icon = ZapIcon;
    label = "An automation";
  } else if (item.type.startsWith("sla_")) {
    Icon = AlarmClockIcon;
    label = "track0's SLA timer";
  }
  return (
    <span
      className="bg-muted text-muted-foreground inline-flex size-5 shrink-0 items-center justify-center rounded-full"
      title={label}
    >
      <Icon aria-hidden="true" className="size-3" />
    </span>
  );
}

function isDigestValue(value: string): value is DigestValue {
  return DIGEST_OPTIONS.some((option) => option.value === value);
}

function useRefreshInbox() {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({ queryKey: orpc.notifications.key() });
}

function DigestSetting() {
  const refresh = useRefreshInbox();
  const settings = useQuery(orpc.notifications.settings.queryOptions());
  const save = useMutation({
    mutationFn: (emailDigest: DigestValue) =>
      client.notifications.updateSettings({ emailDigest }),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message),
  });
  return (
    <label className="text-muted-foreground flex items-center gap-1 text-xs">
      <MailIcon className="size-3.5" />
      <span className="sr-only">Email digest</span>
      <select
        className="bg-transparent text-xs outline-none"
        onChange={(event) => {
          if (isDigestValue(event.target.value)) {
            save.mutate(event.target.value);
          }
        }}
        value={settings.data?.emailDigest ?? "daily"}
      >
        {DIGEST_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function NotificationRow({ item }: { item: Notification }) {
  const { workspace } = useWorkspace();
  const router = useRouter();
  const refresh = useRefreshInbox();
  const mark = useMutation({
    mutationFn: (read: boolean) =>
      client.notifications.mark({
        workspaceId: workspace.id,
        notificationIds: [item.id],
        read,
      }),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message),
  });
  const unread = !item.readAt;
  return (
    <div
      className={cn(
        "group hover:bg-muted/50 relative flex items-center gap-3 border-b px-4 py-2.5 text-sm",
        unread && "bg-primary/[0.03]"
      )}
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0",
          unread ? "bg-primary" : "bg-transparent"
        )}
      />
      <ActorAvatar item={item} />
      <button
        className="grid min-w-0 flex-1 gap-0.5 text-left after:absolute after:inset-0"
        onClick={() => {
          if (unread) {
            mark.mutate(true);
          }
          router.push(`/${workspace.slug}/issue/${item.identifier}`);
        }}
        type="button"
      >
        <span className={cn("truncate", unread && "font-medium")}>
          <span className="text-muted-foreground mr-1.5 font-mono text-xs">
            {item.identifier}
          </span>
          {item.issueTitle}
        </span>
        <span className="text-muted-foreground truncate text-xs">
          {item.summary}
        </span>
      </button>
      <time
        className="text-muted-foreground shrink-0 text-xs"
        dateTime={item.createdAt.toISOString()}
      >
        {TIME_FORMAT.format(item.createdAt)}
      </time>
      <Button
        className="relative z-10 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        onClick={() => mark.mutate(unread)}
        size="xs"
        variant="ghost"
      >
        {unread ? "Mark read" : "Mark unread"}
      </Button>
    </div>
  );
}

export default function InboxPage() {
  const { workspace } = useWorkspace();
  const refresh = useRefreshInbox();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const inbox = useQuery(
    orpc.notifications.list.queryOptions({
      input: { workspaceId: workspace.id, unreadOnly },
    })
  );
  const markAll = useMutation({
    mutationFn: () =>
      client.notifications.mark({ workspaceId: workspace.id, read: true }),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message),
  });
  const clearRead = useMutation({
    mutationFn: () =>
      client.notifications.clearRead({ workspaceId: workspace.id }),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message),
  });
  const items = inbox.data ?? [];
  const hasUnread = items.some((item) => !item.readAt);
  const hasRead = items.some((item) => item.readAt);

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Inbox">
        <DigestSetting />
        <Button
          aria-pressed={unreadOnly}
          className={cn("ml-2", unreadOnly && "bg-muted")}
          onClick={() => setUnreadOnly(!unreadOnly)}
          size="sm"
          variant="ghost"
        >
          Unread only
        </Button>
        <Button
          disabled={!hasUnread || markAll.isPending}
          onClick={() => markAll.mutate()}
          size="sm"
          variant="ghost"
        >
          <CheckCheckIcon /> Mark all read
        </Button>
        <Button
          disabled={!hasRead || clearRead.isPending}
          onClick={() => clearRead.mutate()}
          size="sm"
          variant="ghost"
        >
          Clear read
        </Button>
      </PageHeader>
      {inbox.data ? null : <Loader />}
      {inbox.data && items.length === 0 ? (
        <div className="mx-auto grid max-w-sm justify-items-center gap-3 p-12 text-center text-sm">
          <InboxIcon className="text-muted-foreground size-6" />
          <p className="font-medium">
            {unreadOnly ? "Nothing unread" : "You're all caught up"}
          </p>
          <p className="text-muted-foreground text-xs">
            You hear about issues you created, are assigned to, commented on or
            subscribed to.
          </p>
        </div>
      ) : null}
      {items.map((item) => (
        <NotificationRow item={item} key={item.id} />
      ))}
    </div>
  );
}

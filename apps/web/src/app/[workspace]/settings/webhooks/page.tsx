"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Checkbox } from "@track0/ui/components/checkbox";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import { cn } from "@track0/ui/lib/utils";
import { ChevronDownIcon, ChevronRightIcon, WebhookIcon } from "lucide-react";
import type { FormEvent } from "react";
import { useState } from "react";
import { toast } from "sonner";

import Loader from "@/components/loader";
import { NewApiKey } from "@/components/new-api-key";
import { PageHeader } from "@/components/page-header";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

const EVENTS = [
  { value: "issue.created", label: "Issue created" },
  { value: "issue.updated", label: "Issue updated" },
  { value: "comment.created", label: "Comment added" },
] as const;
type EventName = (typeof EVENTS)[number]["value"];

const timeFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});

const STATUS_STYLES: Record<string, string> = {
  succeeded: "text-green-700 dark:text-green-400",
  pending: "text-amber-700 dark:text-amber-400",
  failed: "text-red-700 dark:text-red-400",
};

const VERIFY_SNIPPET = `import { createHmac, timingSafeEqual } from "node:crypto";

function isFromTrack0(secret, headers, rawBody) {
  const timestamp = headers["x-track0-timestamp"];
  const expected = "sha256=" + createHmac("sha256", secret)
    .update(\`\${timestamp}.\${rawBody}\`).digest("hex");
  const given = headers["x-track0-signature"] ?? "";
  return given.length === expected.length &&
    timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}`;

function useIsAdmin() {
  const { me, members } = useWorkspace();
  const role = members.find((entry) => entry.id === me.id)?.role ?? "";
  return role.startsWith("owner") || role.startsWith("admin");
}

/** "HTTP 500", or the error when there was no answer, and the tries. */
function describeOutcome(delivery: {
  attempts: number;
  error: string | null;
  responseStatus: number | null;
}) {
  const result = delivery.responseStatus
    ? `HTTP ${delivery.responseStatus}`
    : (delivery.error ?? "");
  return delivery.attempts > 1
    ? `${result} · ${delivery.attempts} attempts`
    : result;
}

function Deliveries({ webhookId }: { webhookId: string }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const deliveries = useQuery({
    ...orpc.webhooks.deliveries.queryOptions({
      input: { workspaceId: workspace.id, webhookId },
    }),
    refetchInterval: 3000,
  });
  const redeliver = useMutation({
    mutationFn: (deliveryId: string) =>
      client.webhooks.redeliver({ workspaceId: workspace.id, deliveryId }),
    onSuccess: () => {
      toast.success("Queued again");
      queryClient.invalidateQueries({ queryKey: orpc.webhooks.key() });
    },
    onError: (error) => toast.error(error.message),
  });
  if (!deliveries.data) {
    return <Loader />;
  }
  if (deliveries.data.length === 0) {
    return (
      <p className="text-muted-foreground px-1 py-2 text-xs">
        No deliveries yet. Change an issue, or send a test.
      </p>
    );
  }
  return (
    <ul className="grid text-xs">
      {deliveries.data.map((delivery) => (
        <li
          className="flex items-center gap-3 border-t py-1.5"
          key={delivery.id}
        >
          <span
            className={cn(
              "w-16 font-medium capitalize",
              STATUS_STYLES[delivery.status]
            )}
          >
            {delivery.status}
          </span>
          <code className="w-32">{delivery.event}</code>
          <span className="text-muted-foreground w-36">
            {timeFormat.format(delivery.createdAt)}
          </span>
          <span className="text-muted-foreground min-w-0 flex-1 truncate">
            {describeOutcome(delivery)}
          </span>
          <Button
            disabled={redeliver.isPending}
            onClick={() => redeliver.mutate(delivery.id)}
            size="xs"
            variant="ghost"
          >
            Redeliver
          </Button>
        </li>
      ))}
    </ul>
  );
}

interface WebhookRow {
  description: string | null;
  enabled: boolean;
  events: string[];
  id: string;
  lastStatus: string | null;
  url: string;
}

function WebhookItem({ hook }: { hook: WebhookRow }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: orpc.webhooks.key() });
  const input = { workspaceId: workspace.id, id: hook.id };

  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      client.webhooks.update({ ...input, enabled }),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message),
  });
  const test = useMutation({
    mutationFn: () => client.webhooks.test(input),
    onSuccess: () => {
      toast.success("Test sent");
      setOpen(true);
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  const reveal = useMutation({
    mutationFn: () => client.webhooks.revealSecret(input),
    onSuccess: (result) => setSecret(result.secret),
    onError: (error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: () => client.webhooks.delete(input),
    onSuccess: () => {
      toast.success("Webhook deleted");
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });

  const events =
    hook.events.length === 0
      ? "All events"
      : hook.events
          .map(
            (name) =>
              EVENTS.find((event) => event.value === name)?.label ?? name
          )
          .join(", ");

  return (
    <li className="grid gap-2 border-b py-3">
      <div className="flex items-center gap-3">
        <Button
          aria-expanded={open}
          aria-label={open ? "Hide deliveries" : "Show deliveries"}
          onClick={() => setOpen(!open)}
          size="icon-xs"
          variant="ghost"
        >
          {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
        </Button>
        <div className="grid min-w-0 flex-1">
          <span className="truncate font-mono text-xs">{hook.url}</span>
          <span className="text-muted-foreground truncate text-xs">
            {hook.description ? `${hook.description} · ` : ""}
            {events}
            {hook.lastStatus ? ` · last delivery ${hook.lastStatus}` : ""}
          </span>
        </div>
        <Label className="text-xs font-normal">
          <Checkbox
            checked={hook.enabled}
            disabled={toggle.isPending}
            onCheckedChange={(checked) => toggle.mutate(checked)}
          />
          Enabled
        </Label>
        <Button
          disabled={test.isPending}
          onClick={() => test.mutate()}
          size="xs"
          variant="outline"
        >
          Send test
        </Button>
        <Button
          disabled={reveal.isPending}
          onClick={() => reveal.mutate()}
          size="xs"
          variant="ghost"
        >
          Secret
        </Button>
        <Button
          aria-label={
            confirming ? "Click again to delete the webhook" : "Delete webhook"
          }
          disabled={remove.isPending}
          onBlur={() => setConfirming(false)}
          onClick={() => {
            if (confirming) {
              remove.mutate();
              return;
            }
            setConfirming(true);
          }}
          size="xs"
          variant={confirming ? "destructive" : "ghost"}
        >
          {confirming ? "Delete?" : "Delete"}
        </Button>
      </div>
      {secret ? (
        <NewApiKey
          note="The signing secret. Your receiver uses it to check the X-Track0-Signature header."
          secret={secret}
        />
      ) : null}
      {open ? (
        <div className="pl-9">
          <Deliveries webhookId={hook.id} />
        </div>
      ) : null}
    </li>
  );
}

function CreateWebhookForm() {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [events, setEvents] = useState<EventName[]>(
    EVENTS.map((event) => event.value)
  );
  const [secret, setSecret] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () =>
      client.webhooks.create({
        workspaceId: workspace.id,
        url: url.trim(),
        description: description.trim() || undefined,
        // Every event ticked means "all", which also covers events added
        // later.
        events: events.length === EVENTS.length ? [] : events,
      }),
    onSuccess: (created) => {
      setSecret(created.secret);
      setUrl("");
      setDescription("");
      setEvents(EVENTS.map((event) => event.value));
      queryClient.invalidateQueries({ queryKey: orpc.webhooks.key() });
    },
    onError: (error) => toast.error(error.message),
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (url.trim() && events.length > 0) {
      create.mutate();
    }
  };

  return (
    <form className="grid gap-2" onSubmit={onSubmit}>
      <Label htmlFor="webhook-url">New webhook</Label>
      <Input
        id="webhook-url"
        onChange={(event) => setUrl(event.target.value)}
        placeholder="https://example.com/track0-hook"
        value={url}
      />
      <Input
        aria-label="Description"
        maxLength={200}
        onChange={(event) => setDescription(event.target.value)}
        placeholder="What it's for (optional)"
        value={description}
      />
      <fieldset className="flex flex-wrap gap-4 text-xs">
        <legend className="sr-only">Events</legend>
        {EVENTS.map((event) => (
          <Label className="text-xs font-normal" key={event.value}>
            <Checkbox
              checked={events.includes(event.value)}
              onCheckedChange={(checked) =>
                setEvents(
                  checked
                    ? [...events, event.value]
                    : events.filter((name) => name !== event.value)
                )
              }
            />
            {event.label}
          </Label>
        ))}
      </fieldset>
      <Button
        className="justify-self-start"
        disabled={!url.trim() || events.length === 0 || create.isPending}
        type="submit"
      >
        Add webhook
      </Button>
      {secret ? (
        <NewApiKey
          note="Webhook added. This is its signing secret; you can see it again with the Secret button."
          secret={secret}
        />
      ) : null}
    </form>
  );
}

export default function WebhooksPage() {
  const { workspace } = useWorkspace();
  const isAdmin = useIsAdmin();
  const hooks = useQuery({
    ...orpc.webhooks.list.queryOptions({
      input: { workspaceId: workspace.id },
    }),
    enabled: isAdmin,
    refetchInterval: 5000,
  });

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Webhooks" />
      <div className="mx-auto grid w-full max-w-3xl gap-6 p-6">
        <section className="grid gap-2">
          <p className="text-muted-foreground text-xs">
            track0 sends a POST with a JSON body to each webhook when an issue
            in {workspace.name} is created or changed, or gets a comment. Every
            delivery is signed: <code>X-Track0-Signature</code> is an
            HMAC-SHA256 of <code>{"<timestamp>.<body>"}</code> with the
            webhook's secret, and <code>X-Track0-Timestamp</code> holds the
            timestamp. A delivery that doesn't get a 2xx answer is retried after
            1 minute, 5 minutes, 30 minutes, 2 hours and 6 hours.
          </p>
          <details className="text-xs">
            <summary className="cursor-pointer">Checking the signature</summary>
            <pre className="bg-muted mt-2 overflow-x-auto p-3">
              {VERIFY_SNIPPET}
            </pre>
          </details>
        </section>

        {isAdmin ? (
          <>
            <CreateWebhookForm />
            {hooks.data ? (
              <ul className="grid border-t">
                {hooks.data.length === 0 ? (
                  <li className="text-muted-foreground flex items-center gap-2 py-4 text-xs">
                    <WebhookIcon className="size-4" />
                    No webhooks yet.
                  </li>
                ) : null}
                {hooks.data.map((hook) => (
                  <WebhookItem hook={hook} key={hook.id} />
                ))}
              </ul>
            ) : (
              <Loader />
            )}
          </>
        ) : (
          <p className="text-xs">
            Only workspace owners and admins can manage webhooks.
          </p>
        )}
      </div>
    </div>
  );
}

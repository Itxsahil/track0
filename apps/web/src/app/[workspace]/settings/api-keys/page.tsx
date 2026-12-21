"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, buttonVariants } from "@track0/ui/components/button";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import { ExternalLinkIcon, KeyRoundIcon } from "lucide-react";
import type { FormEvent } from "react";
import { useState } from "react";
import { toast } from "sonner";

import Loader from "@/components/loader";
import { NewApiKey } from "@/components/new-api-key";
import { PageHeader } from "@/components/page-header";
import { getServerUrl } from "@/lib/server-url";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

function formatDate(value: Date | null) {
  return value ? dateFormat.format(value) : "never";
}

function RevokeButton({ id, name }: { id: string; name: string }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const revoke = useMutation({
    mutationFn: () => client.apiKeys.revoke({ workspaceId: workspace.id, id }),
    onSuccess: () => {
      toast.success(`Revoked ${name}`);
      queryClient.invalidateQueries({ queryKey: orpc.apiKeys.key() });
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <Button
      aria-label={
        confirming ? `Click again to revoke ${name}` : `Revoke ${name}`
      }
      disabled={revoke.isPending}
      onBlur={() => setConfirming(false)}
      onClick={() => {
        if (confirming) {
          revoke.mutate();
          return;
        }
        setConfirming(true);
      }}
      size="xs"
      variant={confirming ? "destructive" : "ghost"}
    >
      {confirming ? "Revoke?" : "Revoke"}
    </Button>
  );
}

export default function ApiKeysPage() {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const keys = useQuery(
    orpc.apiKeys.list.queryOptions({ input: { workspaceId: workspace.id } })
  );
  const create = useMutation({
    mutationFn: (keyName: string) =>
      client.apiKeys.create({ workspaceId: workspace.id, name: keyName }),
    onSuccess: (created) => {
      setSecret(created.secret);
      setName("");
      queryClient.invalidateQueries({ queryKey: orpc.apiKeys.key() });
    },
    onError: (error) => toast.error(error.message),
  });
  const docsUrl = `${getServerUrl()}/api/v1`;
  const mcpUrl = `${getServerUrl()}/mcp`;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) {
      create.mutate(name.trim());
    }
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="API keys" />
      <div className="mx-auto grid w-full max-w-2xl gap-6 p-6">
        <section className="grid gap-2 text-sm">
          <p className="text-muted-foreground text-xs">
            A key lets scripts, CI and AI agents use the track0 API in{" "}
            {workspace.name}. It acts as you, so it can do what you can do in
            this workspace and nothing in your other workspaces.
          </p>
          <pre className="bg-muted overflow-x-auto p-3 text-xs">
            {`curl -X POST ${docsUrl}/teams/list \\
  -H "Authorization: Bearer t0_…" \\
  -H "Content-Type: application/json" \\
  -d '{"workspaceId":"${workspace.id}"}'`}
          </pre>
          <a
            className={buttonVariants({
              size: "sm",
              variant: "outline",
              className: "justify-self-start",
            })}
            href={docsUrl}
            rel="noopener"
            target="_blank"
          >
            <ExternalLinkIcon />
            API reference
          </a>
        </section>

        <section className="grid gap-2 text-sm">
          <h2 className="text-sm font-medium">Connect an AI agent (MCP)</h2>
          <p className="text-muted-foreground text-xs">
            track0 runs an MCP server at <code>{mcpUrl}</code>. Give an AI
            client a key and it can list, search, create and update issues,
            comment and read its inbox. Use a key from Settings → Agents so its
            work shows under the agent's name. For Claude Code:
          </p>
          <pre className="bg-muted overflow-x-auto p-3 text-xs">
            {`claude mcp add --transport http track0 ${mcpUrl} \\
  --header "Authorization: Bearer t0_…"`}
          </pre>
        </section>

        <form className="grid gap-2" onSubmit={onSubmit}>
          <Label htmlFor="api-key-name">New key</Label>
          <div className="flex gap-2">
            <Input
              id="api-key-name"
              maxLength={60}
              onChange={(event) => setName(event.target.value)}
              placeholder="What it's for, such as CI or Claude"
              value={name}
            />
            <Button disabled={!name.trim() || create.isPending} type="submit">
              Create key
            </Button>
          </div>
        </form>

        {secret ? <NewApiKey secret={secret} /> : null}

        {keys.data ? (
          <ul className="grid border-t">
            {keys.data.length === 0 ? (
              <li className="text-muted-foreground py-4 text-xs">
                No keys yet.
              </li>
            ) : null}
            {keys.data.map((key) => (
              <li
                className="flex items-center gap-3 border-b py-2 text-sm"
                key={key.id}
              >
                <KeyRoundIcon className="text-muted-foreground size-4" />
                <div className="grid min-w-0 flex-1">
                  <span className="truncate font-medium">{key.name}</span>
                  <span className="text-muted-foreground text-xs">
                    <code>{key.prefix}…</code> · {key.userName} · created{" "}
                    {formatDate(key.createdAt)} · last used{" "}
                    {formatDate(key.lastUsedAt)}
                  </span>
                </div>
                <RevokeButton id={key.id} name={key.name} />
              </li>
            ))}
          </ul>
        ) : (
          <Loader />
        )}
      </div>
    </div>
  );
}

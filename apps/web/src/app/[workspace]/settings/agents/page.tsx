"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import { BotIcon, KeyRoundIcon } from "lucide-react";
import Link from "next/link";
import type { FormEvent } from "react";
import { useState } from "react";
import { toast } from "sonner";

import Loader from "@/components/loader";
import { NewApiKey } from "@/components/new-api-key";
import { PageHeader } from "@/components/page-header";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

interface AgentRow {
  activeKeys: number;
  description: string | null;
  id: string;
  name: string;
}

function useCanManage() {
  const { me, members } = useWorkspace();
  const role = members.find((entry) => entry.id === me.id)?.role ?? "";
  return role.startsWith("owner") || role.startsWith("admin");
}

function AgentItem({ agent }: { agent: AgentRow }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const canManage = useCanManage();
  const [secret, setSecret] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: orpc.agents.key() });

  const createKey = useMutation({
    mutationFn: () =>
      client.agents.createKey({
        workspaceId: workspace.id,
        agentId: agent.id,
        name: `${agent.name} key`,
      }),
    onSuccess: (created) => {
      setSecret(created.secret);
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: () =>
      client.agents.remove({ workspaceId: workspace.id, agentId: agent.id }),
    onSuccess: () => {
      toast.success(`Removed ${agent.name}`);
      refresh();
      queryClient.invalidateQueries({ queryKey: orpc.workspaces.key() });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <li className="grid gap-2 border-b py-3">
      <div className="flex items-center gap-3">
        <BotIcon className="text-muted-foreground size-4" />
        <div className="grid min-w-0 flex-1">
          <span className="truncate text-sm font-medium">{agent.name}</span>
          <span className="text-muted-foreground truncate text-xs">
            {agent.description ? `${agent.description} · ` : ""}
            {agent.activeKeys === 1
              ? "1 active key"
              : `${agent.activeKeys} active keys`}
          </span>
        </div>
        {canManage ? (
          <>
            <Button
              disabled={createKey.isPending}
              onClick={() => createKey.mutate()}
              size="xs"
              variant="outline"
            >
              <KeyRoundIcon />
              New key
            </Button>
            <Button
              aria-label={
                confirming
                  ? `Click again to remove ${agent.name}`
                  : `Remove ${agent.name}`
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
              {confirming ? "Remove?" : "Remove"}
            </Button>
          </>
        ) : null}
      </div>
      {secret ? <NewApiKey secret={secret} /> : null}
    </li>
  );
}

function CreateAgentForm() {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const create = useMutation({
    mutationFn: () =>
      client.agents.create({
        workspaceId: workspace.id,
        name: name.trim(),
        description: description.trim() || undefined,
      }),
    onSuccess: (created) => {
      toast.success(`${created.name} can now be assigned issues`);
      setName("");
      setDescription("");
      queryClient.invalidateQueries({ queryKey: orpc.agents.key() });
      queryClient.invalidateQueries({ queryKey: orpc.workspaces.key() });
    },
    onError: (error) => toast.error(error.message),
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) {
      create.mutate();
    }
  };

  return (
    <form className="grid gap-2" onSubmit={onSubmit}>
      <Label htmlFor="agent-name">New agent</Label>
      <Input
        id="agent-name"
        maxLength={60}
        onChange={(event) => setName(event.target.value)}
        placeholder="Name, such as Claude"
        value={name}
      />
      <Input
        aria-label="What the agent does"
        maxLength={500}
        onChange={(event) => setDescription(event.target.value)}
        placeholder="What it does (optional)"
        value={description}
      />
      <Button
        className="justify-self-start"
        disabled={!name.trim() || create.isPending}
        type="submit"
      >
        Add agent
      </Button>
    </form>
  );
}

export default function AgentsPage() {
  const { workspace } = useWorkspace();
  const canManage = useCanManage();
  const agents = useQuery(
    orpc.agents.list.queryOptions({ input: { workspaceId: workspace.id } })
  );

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Agents" />
      <div className="mx-auto grid w-full max-w-2xl gap-6 p-6">
        <p className="text-muted-foreground text-xs">
          Agents are AI assistants and bots that work in {workspace.name}.
          Assign them issues like anyone else. An agent has no login: it reads
          its inbox, comments and updates issues through the API with its own
          key. See{" "}
          <Link
            className="underline"
            href={`/${workspace.slug}/settings/api-keys`}
          >
            API keys
          </Link>{" "}
          for how to call the API.
        </p>

        {canManage ? (
          <CreateAgentForm />
        ) : (
          <p className="text-xs">
            Only workspace owners and admins can add agents.
          </p>
        )}

        {agents.data ? (
          <ul className="grid border-t">
            {agents.data.length === 0 ? (
              <li className="text-muted-foreground py-4 text-xs">
                No agents yet.
              </li>
            ) : null}
            {agents.data.map((agent) => (
              <AgentItem agent={agent} key={agent.id} />
            ))}
          </ul>
        ) : (
          <Loader />
        )}
      </div>
    </div>
  );
}

"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import { cn } from "@track0/ui/lib/utils";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

const TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const selectClass =
  "border-input dark:bg-input/30 h-8 w-full border bg-transparent px-2 text-xs";

type Source = "linear" | "jira";

function useStartImport() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: orpc.imports.key() });
    toast.success("Import started. Issues appear as they're copied.");
  };
}

function TeamSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (teamId: string) => void;
}) {
  const { teams } = useWorkspace();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor="import-team">Into team</Label>
      <select
        className={selectClass}
        id="import-team"
        onChange={(event) => onChange(event.target.value)}
        value={value}
      >
        {teams.map((team) => (
          <option key={team.id} value={team.id}>
            {team.name} ({team.key})
          </option>
        ))}
      </select>
    </div>
  );
}

function Field({
  id,
  label,
  hint,
  ...props
}: {
  id: string;
  label: string;
  hint?: React.ReactNode;
} & React.ComponentProps<"input">) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input autoComplete="off" id={id} {...props} />
      {hint ? (
        <p className="text-muted-foreground text-[11px]">{hint}</p>
      ) : null}
    </div>
  );
}

function LinearForm({ teamId }: { teamId: string }) {
  const { workspace } = useWorkspace();
  const started = useStartImport();
  const [apiKey, setApiKey] = useState("");
  const [teamKey, setTeamKey] = useState("");
  const start = useMutation({
    mutationFn: () =>
      client.imports.startLinear({
        workspaceId: workspace.id,
        teamId,
        apiKey,
        teamKey,
      }),
    onSuccess: () => {
      setApiKey("");
      started();
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        start.mutate();
      }}
    >
      <Field
        hint="Linear → Settings → Security & access → Personal API keys. Read access is enough. track0 uses it for this import only and doesn't store it."
        id="linear-key"
        label="Linear API key"
        onChange={(event) => setApiKey(event.target.value)}
        type="password"
        value={apiKey}
      />
      <Field
        id="linear-team"
        label="Linear team key"
        onChange={(event) => setTeamKey(event.target.value.toUpperCase())}
        placeholder="ENG"
        value={teamKey}
      />
      <Button
        className="justify-self-start"
        disabled={!(apiKey && teamKey && teamId) || start.isPending}
        type="submit"
      >
        Import from Linear
      </Button>
    </form>
  );
}

function JiraForm({ teamId }: { teamId: string }) {
  const { workspace } = useWorkspace();
  const started = useStartImport();
  const [site, setSite] = useState("");
  const [email, setEmail] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [projectKey, setProjectKey] = useState("");
  const start = useMutation({
    mutationFn: () =>
      client.imports.startJira({
        workspaceId: workspace.id,
        teamId,
        site,
        email,
        apiToken,
        projectKey,
      }),
    onSuccess: () => {
      setApiToken("");
      started();
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        start.mutate();
      }}
    >
      <Field
        id="jira-site"
        label="Jira Cloud address"
        onChange={(event) => setSite(event.target.value)}
        placeholder="https://acme.atlassian.net"
        value={site}
      />
      <div className="grid grid-cols-2 gap-3">
        <Field
          id="jira-email"
          label="Your Jira email"
          onChange={(event) => setEmail(event.target.value)}
          type="email"
          value={email}
        />
        <Field
          id="jira-project"
          label="Project key"
          onChange={(event) => setProjectKey(event.target.value.toUpperCase())}
          placeholder="PROJ"
          value={projectKey}
        />
      </div>
      <Field
        hint="Create one at id.atlassian.com → Security → API tokens. track0 uses it for this import only and doesn't store it."
        id="jira-token"
        label="Jira API token"
        onChange={(event) => setApiToken(event.target.value)}
        type="password"
        value={apiToken}
      />
      <Button
        className="justify-self-start"
        disabled={
          !(site && email && apiToken && projectKey && teamId) ||
          start.isPending
        }
        type="submit"
      >
        Import from Jira
      </Button>
    </form>
  );
}

function ImportHistory() {
  const { workspace, teams } = useWorkspace();
  const jobs = useQuery({
    ...orpc.imports.list.queryOptions({
      input: { workspaceId: workspace.id },
    }),
    // Poll while a run is going so the counts move.
    refetchInterval: (query) =>
      query.state.data?.some((job) => job.status === "running") ? 2000 : false,
  });
  if (!jobs.data?.length) {
    return null;
  }
  return (
    <section className="grid gap-2">
      <h2 className="text-sm font-medium">Recent imports</h2>
      <ul className="ring-foreground/10 divide-y rounded-lg ring-1">
        {jobs.data.map((job) => {
          const team = teams.find((entry) => entry.id === job.teamId);
          return (
            <li className="grid gap-0.5 px-3 py-2 text-sm" key={job.id}>
              <span className="flex items-center gap-2">
                <span className="font-medium capitalize">{job.source}</span>
                <span className="text-muted-foreground">{job.sourceName}</span>
                <span className="text-muted-foreground">→ {team?.key}</span>
                <span
                  className={cn(
                    "ml-auto text-xs",
                    job.status === "failed" && "text-destructive",
                    job.status === "running" && "text-amber-600"
                  )}
                >
                  {job.status === "running" ? "Importing…" : job.status}
                </span>
              </span>
              <span className="text-muted-foreground text-xs">
                {job.importedCount} imported
                {job.skippedCount ? `, ${job.skippedCount} already here` : ""}
                {" · "}
                {TIME_FORMAT.format(job.createdAt)}
              </span>
              {job.error ? (
                <span className="text-destructive text-xs">{job.error}</span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default function ImportPage() {
  const { teams } = useWorkspace();
  const [source, setSource] = useState<Source>("linear");
  const [teamId, setTeamId] = useState("");
  const target = teamId || teams[0]?.id || "";

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Import" />
      <div className="mx-auto grid w-full max-w-xl gap-6 p-6">
        <p className="text-muted-foreground text-xs">
          Copy issues from Linear or Jira into one of your teams, with their
          status, priority, assignee (matched by email), labels, due date,
          sub-issues and comments. Running an import again only adds what's new.
          Workspace owners and admins can import.
        </p>
        <div className="ring-border flex w-fit rounded-lg ring-1">
          {(["linear", "jira"] as const).map((entry) => (
            <Button
              aria-pressed={source === entry}
              className={source === entry ? "bg-muted" : undefined}
              key={entry}
              onClick={() => setSource(entry)}
              size="sm"
              variant="ghost"
            >
              {entry === "linear" ? "Linear" : "Jira"}
            </Button>
          ))}
        </div>
        {teams.length === 0 ? (
          <p className="text-sm">Create a team first, from the sidebar.</p>
        ) : (
          <>
            <TeamSelect onChange={setTeamId} value={target} />
            {source === "linear" ? (
              <LinearForm teamId={target} />
            ) : (
              <JiraForm teamId={target} />
            )}
          </>
        )}
        <ImportHistory />
      </div>
    </div>
  );
}

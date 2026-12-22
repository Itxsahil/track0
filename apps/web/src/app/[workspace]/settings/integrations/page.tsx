"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, buttonVariants } from "@track0/ui/components/button";
import { GitPullRequestIcon } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { toast } from "sonner";

import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

function GitHubCard() {
  const { workspace } = useWorkspace();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const status = useQuery(
    orpc.integrations.github.queryOptions({
      input: { workspaceId: workspace.id },
    })
  );
  const disconnect = useMutation({
    mutationFn: (id: string) =>
      client.integrations.disconnectGitHub({ workspaceId: workspace.id, id }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: orpc.integrations.key() }),
    onError: (error) => toast.error(error.message),
  });
  if (!status.data) {
    return <Loader />;
  }
  const { configured, installUrl, installations } = status.data;

  return (
    <section className="ring-foreground/10 grid gap-3 rounded-lg p-4 ring-1">
      <header className="flex items-center gap-2">
        <GitPullRequestIcon className="size-4" />
        <h2 className="text-sm font-medium">GitHub</h2>
        {installUrl ? (
          <a
            className={buttonVariants({ size: "sm", className: "ml-auto" })}
            href={installUrl}
          >
            {installations.length > 0
              ? "Connect another account"
              : "Connect GitHub"}
          </a>
        ) : null}
      </header>
      <p className="text-muted-foreground text-xs">
        Name a branch after an issue, like <code>eng-142-fix-login</code>, or
        put the identifier in the pull request title. track0 links the pull
        request to the issue, and merging it moves the issue to Done.
      </p>
      {params.get("github") === "connected" ? (
        <p className="text-xs text-green-700 dark:text-green-400">
          GitHub is connected.
        </p>
      ) : null}
      {configured ? null : (
        <p className="text-xs">
          This server has no GitHub App yet. Whoever runs track0 can register
          one and set <code>GITHUB_APP_SLUG</code>,{" "}
          <code>GITHUB_APP_CLIENT_ID</code>,{" "}
          <code>GITHUB_APP_CLIENT_SECRET</code> and{" "}
          <code>GITHUB_WEBHOOK_SECRET</code>; the README explains how.
        </p>
      )}
      {configured && !installUrl ? (
        <p className="text-muted-foreground text-xs">
          Only workspace owners and admins can connect GitHub.
        </p>
      ) : null}
      {installations.length > 0 ? (
        <ul className="grid gap-1 border-t pt-3">
          {installations.map((installation) => (
            <li
              className="flex items-center gap-2 text-sm"
              key={installation.id}
            >
              <span className="font-medium">{installation.accountLogin}</span>
              <span className="text-muted-foreground text-xs">connected</span>
              {installUrl ? (
                <Button
                  className="ml-auto"
                  disabled={disconnect.isPending}
                  onClick={() => disconnect.mutate(installation.id)}
                  size="xs"
                  variant="ghost"
                >
                  Disconnect
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export default function IntegrationsPage() {
  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Integrations" />
      <div className="mx-auto grid w-full max-w-2xl gap-4 p-6">
        <Suspense fallback={<Loader />}>
          <GitHubCard />
        </Suspense>
      </div>
    </div>
  );
}

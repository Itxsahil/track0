"use client";

import { useParams, usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";

import { AppSidebar } from "@/components/app-sidebar";
import { CommandMenuProvider } from "@/components/command-menu";
import { CreateIssueProvider } from "@/components/create-issue-dialog";
import Loader from "@/components/loader";
import { WorkspaceGate } from "@/components/workspace-gate";
import { authClient } from "@/lib/auth-client";
import { useMyWorkspaces, WorkspaceProvider } from "@/lib/workspace";
import { SyncProvider, useSyncPending } from "@/lib/zero";

export default function WorkspaceLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { workspace: slug } = useParams<{ workspace: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const session = authClient.useSession();
  const workspaces = useMyWorkspaces();
  // The sync token loads alongside the workspaces, not after them.
  const syncPending = useSyncPending(session.data?.user.id);

  useEffect(() => {
    if (!(session.isPending || session.data)) {
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    }
  }, [router, pathname, session.isPending, session.data]);

  if (
    session.isPending ||
    !session.data ||
    workspaces.isPending ||
    syncPending
  ) {
    return (
      <main className="flex min-h-svh items-center justify-center">
        <Loader />
      </main>
    );
  }

  const workspace = workspaces.data?.find((entry) => entry.slug === slug);
  if (!workspace) {
    return (
      <main className="flex min-h-svh flex-col items-center justify-center gap-2 text-sm">
        <p>This workspace doesn't exist, or you're not a member.</p>
        <a className="underline" href="/">
          Go to your workspaces
        </a>
      </main>
    );
  }

  return (
    <WorkspaceGate workspace={workspace}>
      <SyncProvider userId={session.data.user.id}>
        <WorkspaceProvider
          me={{ id: session.data.user.id, name: session.data.user.name }}
          workspace={{
            id: workspace.id,
            name: workspace.name,
            slug: workspace.slug,
          }}
        >
          <CreateIssueProvider>
            <CommandMenuProvider>
              {/* Sidebar on the window frame, the page in an inset panel (as in c0). */}
              <div className="bg-frame flex h-svh overflow-clip">
                <AppSidebar />
                {/* On a phone the page fills the screen, without the frame. */}
                <div className="flex min-w-0 flex-1 flex-col md:py-2 md:pr-2">
                  <main className="bg-background border-border min-h-0 flex-1 overflow-auto md:rounded-xl md:border md:shadow-xs">
                    {children}
                  </main>
                </div>
              </div>
            </CommandMenuProvider>
          </CreateIssueProvider>
        </WorkspaceProvider>
      </SyncProvider>
    </WorkspaceGate>
  );
}

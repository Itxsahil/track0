"use client";

import { useParams, usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";

import { AppSidebar } from "@/components/app-sidebar";
import { CommandMenuProvider } from "@/components/command-menu";
import { CreateIssueProvider } from "@/components/create-issue-dialog";
import Loader from "@/components/loader";
import { authClient } from "@/lib/auth-client";
import { useMyWorkspaces, WorkspaceProvider } from "@/lib/workspace";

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

  useEffect(() => {
    if (!(session.isPending || session.data)) {
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    }
  }, [router, pathname, session.isPending, session.data]);

  if (session.isPending || !session.data || workspaces.isPending) {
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
          <div className="grid h-svh grid-cols-[13.5rem_1fr]">
            <AppSidebar />
            <main className="min-w-0 overflow-auto">{children}</main>
          </div>
        </CommandMenuProvider>
      </CreateIssueProvider>
    </WorkspaceProvider>
  );
}

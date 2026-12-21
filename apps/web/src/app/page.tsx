"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import Loader from "@/components/loader";
import { authClient } from "@/lib/auth-client";
import { useMyWorkspaces } from "@/lib/workspace";

/** Sends you to your first workspace, to onboarding, or to sign in. */
export default function Home() {
  const router = useRouter();
  const session = authClient.useSession();
  const workspaces = useMyWorkspaces();

  useEffect(() => {
    if (session.isPending) {
      return;
    }
    if (!session.data) {
      router.replace("/login");
      return;
    }
    if (workspaces.isPending) {
      return;
    }
    const [first] = workspaces.data ?? [];
    router.replace(first ? `/${first.slug}/my-issues` : "/onboarding");
  }, [
    router,
    session.isPending,
    session.data,
    workspaces.isPending,
    workspaces.data,
  ]);

  return (
    <main className="flex min-h-svh items-center justify-center">
      <Loader />
    </main>
  );
}

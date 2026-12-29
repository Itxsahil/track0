"use client";

import { useQuery } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { useState } from "react";
import { toast } from "sonner";

import Loader from "@/components/loader";
import { authClient } from "@/lib/auth-client";
import { listMethods, SIGN_IN_METHOD_NAMES } from "@/lib/sign-in-labels";
import { orpc } from "@/utils/orpc";

/**
 * Shown when the workspace allows only some ways in (Settings → Security)
 * and this session signed in another way, as in Linear.
 */
function SignInRequired({
  name,
  slug,
  allowed,
  current,
}: {
  name: string;
  slug: string;
  allowed: readonly string[];
  current: string | null;
}) {
  const [pending, setPending] = useState(false);
  const signInAgain = async () => {
    setPending(true);
    const { error } = await authClient.signOut();
    if (error) {
      setPending(false);
      toast.error(error.message || error.statusText);
      return;
    }
    const params = new URLSearchParams({
      next: `/${slug}`,
      workspace: name,
      methods: allowed.join(","),
    });
    window.location.assign(`/login?${params.toString()}`);
  };
  return (
    <main className="flex min-h-svh items-center justify-center p-4">
      <div className="grid w-full max-w-sm gap-4 text-center">
        <h1 className="text-lg font-semibold">
          {name} asks you to sign in with {listMethods(allowed)}
        </h1>
        <p className="text-muted-foreground text-sm">
          {current
            ? `You signed in with ${SIGN_IN_METHOD_NAMES[current] ?? current} this time, which this workspace doesn't allow.`
            : "This workspace doesn't allow the way you signed in."}{" "}
          Your other workspaces aren't affected.
        </p>
        <Button className="h-10" disabled={pending} onClick={signInAgain}>
          Sign in again
        </Button>
        <a className="text-muted-foreground text-sm underline" href="/">
          Go to your other workspaces
        </a>
      </div>
    </main>
  );
}

/** Asks whether this sign-in may open the workspace before loading it. */
export function WorkspaceGate({
  workspace,
  children,
}: {
  workspace: { id: string; name: string; slug: string };
  children: React.ReactNode;
}) {
  const access = useQuery(
    orpc.workspaces.access.queryOptions({
      input: { workspaceId: workspace.id },
    })
  );
  const { data } = access;
  // If the check itself failed, the pages show their own errors.
  if (!data) {
    return access.isError ? (
      children
    ) : (
      <main className="flex min-h-svh items-center justify-center">
        <Loader />
      </main>
    );
  }
  if (!data.allowed) {
    return (
      <SignInRequired
        allowed={data.allowedMethods ?? []}
        current={data.signInMethod}
        name={workspace.name}
        slug={workspace.slug}
      />
    );
  }
  return children;
}

"use client";

import { useQuery } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import Loader from "@/components/loader";
import { authClient } from "@/lib/auth-client";

export default function InvitePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const session = authClient.useSession();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!(session.isPending || session.data)) {
      router.replace(`/login?next=/invite/${id}`);
    }
  }, [router, id, session.isPending, session.data]);

  const invitation = useQuery({
    queryKey: ["invitation", id],
    enabled: Boolean(session.data),
    queryFn: async () => {
      const result = await authClient.organization.getInvitation({
        query: { id },
      });
      if (result.error) {
        throw new Error(result.error.message ?? "Invitation not found");
      }
      return result.data;
    },
    retry: false,
  });

  async function respond(accept: boolean) {
    setBusy(true);
    const result = accept
      ? await authClient.organization.acceptInvitation({ invitationId: id })
      : await authClient.organization.rejectInvitation({ invitationId: id });
    if (result.error) {
      toast.error(result.error.message ?? "Something went wrong");
      setBusy(false);
      return;
    }
    // A full load, so the workspace list includes the one just joined.
    window.location.assign(
      accept && invitation.data
        ? `/${invitation.data.organizationSlug}/my-issues`
        : "/"
    );
  }

  return (
    <main className="flex min-h-svh items-center justify-center p-4">
      <div className="bg-card ring-foreground/10 grid w-full max-w-sm gap-4 rounded-xl p-6 ring-1">
        {invitation.data ? (
          <>
            <div>
              <h1 className="text-base font-medium">
                Join {invitation.data.organizationName}
              </h1>
              <p className="text-muted-foreground text-xs">
                {invitation.data.inviterEmail} invited you as{" "}
                {invitation.data.role}.
              </p>
            </div>
            <div className="flex gap-2">
              <Button disabled={busy} onClick={() => respond(true)}>
                Accept
              </Button>
              <Button
                disabled={busy}
                onClick={() => respond(false)}
                variant="ghost"
              >
                Decline
              </Button>
            </div>
          </>
        ) : null}
        {invitation.isError ? (
          <p className="text-sm">
            This invitation isn't valid. It may have expired, been used, or be
            meant for another email address.
          </p>
        ) : null}
        {invitation.data || invitation.isError ? null : <Loader />}
      </div>
    </main>
  );
}

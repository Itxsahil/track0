"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Checkbox } from "@track0/ui/components/checkbox";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import { GlobeIcon, XIcon } from "lucide-react";
import type { FormEvent } from "react";
import { useState } from "react";
import { toast } from "sonner";

import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import type { WorkspaceSignInMethod } from "@/lib/sign-in-labels";
import {
  SIGN_IN_METHOD_NAMES,
  WORKSPACE_SIGN_IN_METHODS,
} from "@/lib/sign-in-labels";
import { useSignInMethods } from "@/lib/sign-in-methods";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

/** Which server switch turns each workspace method on. */
const SERVER_SWITCH = {
  "email-code": "emailCode",
  google: "google",
  github: "github",
  passkey: "passkey",
  sso: "sso",
} as const;

interface Security {
  allowedMethods: WorkspaceSignInMethod[] | null;
  approvedDomains: string[];
}

function useSaveSecurity(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (security: Security) =>
      client.workspaces.updateSecurity({ workspaceId, ...security }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: orpc.workspaces.security.key(),
      });
    },
    onError: (error) => toast.error(error.message),
  });
}

/** Every way in the server offers, or only some of them. */
function AllowedMethods({
  security,
  offered,
  current,
}: {
  security: Security;
  offered: readonly WorkspaceSignInMethod[];
  current: string | null;
}) {
  const { workspace } = useWorkspace();
  const save = useSaveSecurity(workspace.id);
  const [restricted, setRestricted] = useState(
    security.allowedMethods !== null
  );
  const [chosen, setChosen] = useState<WorkspaceSignInMethod[]>(
    security.allowedMethods ?? [...offered]
  );
  const toggle = (method: WorkspaceSignInMethod, on: boolean) =>
    setChosen((list) =>
      on ? [...list, method] : list.filter((entry) => entry !== method)
    );
  const allowedMethods = restricted
    ? offered.filter((method) => chosen.includes(method))
    : null;
  const leavesYouOut =
    allowedMethods !== null &&
    !(current && allowedMethods.some((method) => method === current));
  const unchanged =
    JSON.stringify(allowedMethods) === JSON.stringify(security.allowedMethods);

  return (
    <section className="grid gap-3">
      <div className="grid gap-1">
        <h2 className="text-sm font-medium">Ways to sign in</h2>
        <p className="text-muted-foreground text-xs">
          Which ways in reach {workspace.name}. Someone signed in another way is
          asked to sign in again with one of these. API keys keep working.
        </p>
      </div>
      <div className="grid gap-2 rounded-lg border p-3">
        <Label className="flex items-center gap-2 font-normal">
          <input
            checked={!restricted}
            className="accent-brand"
            name="allowed"
            onChange={() => setRestricted(false)}
            type="radio"
          />
          Every way this server offers
        </Label>
        <Label className="flex items-center gap-2 font-normal">
          <input
            checked={restricted}
            className="accent-brand"
            name="allowed"
            onChange={() => setRestricted(true)}
            type="radio"
          />
          Only these
        </Label>
        {restricted ? (
          <div className="grid gap-2 pl-6">
            {offered.map((method) => (
              <Label
                className="flex items-center gap-2 font-normal"
                key={method}
              >
                <Checkbox
                  checked={chosen.includes(method)}
                  onCheckedChange={(on) => toggle(method, on === true)}
                />
                {SIGN_IN_METHOD_NAMES[method]}
                {method === current ? (
                  <span className="text-muted-foreground text-xs">
                    (how you signed in)
                  </span>
                ) : null}
              </Label>
            ))}
          </div>
        ) : null}
      </div>
      {leavesYouOut ? (
        <p className="text-destructive text-xs" role="alert">
          Keep the way you signed in this time, or you'd lose access yourself.
        </p>
      ) : null}
      <div>
        <Button
          disabled={
            save.isPending ||
            unchanged ||
            leavesYouOut ||
            allowedMethods?.length === 0
          }
          onClick={() =>
            save.mutate(
              { allowedMethods, approvedDomains: security.approvedDomains },
              { onSuccess: () => toast.success("Saved the ways to sign in") }
            )
          }
        >
          Save
        </Button>
      </div>
    </section>
  );
}

/** Email domains whose people may join without an invitation. */
function ApprovedDomains({ security }: { security: Security }) {
  const { workspace } = useWorkspace();
  const save = useSaveSecurity(workspace.id);
  const [domain, setDomain] = useState("");
  const update = (approvedDomains: string[], done: string) =>
    save.mutate(
      { allowedMethods: security.allowedMethods, approvedDomains },
      {
        onSuccess: () => {
          setDomain("");
          toast.success(done);
        },
      }
    );
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (domain.trim()) {
      update(
        [...security.approvedDomains, domain.trim()],
        `People at ${domain.trim()} can join`
      );
    }
  };

  return (
    <section className="grid gap-3">
      <div className="grid gap-1">
        <h2 className="text-sm font-medium">Approved email domains</h2>
        <p className="text-muted-foreground text-xs">
          Anyone who proves an address at these domains can join{" "}
          {workspace.name} as a member, without an invitation. Add your own
          email's domain, or one verified in Settings → SSO.
        </p>
      </div>
      {security.approvedDomains.length > 0 ? (
        <ul className="divide-y rounded-lg border">
          {security.approvedDomains.map((entry) => (
            <li className="flex h-11 items-center gap-3 px-3" key={entry}>
              <GlobeIcon className="text-muted-foreground size-4" />
              <span className="flex-1 text-sm">{entry}</span>
              <Button
                aria-label={`Remove ${entry}`}
                disabled={save.isPending}
                onClick={() =>
                  update(
                    security.approvedDomains.filter((item) => item !== entry),
                    `Removed ${entry}`
                  )
                }
                size="icon-xs"
                variant="ghost"
              >
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <form className="flex gap-2" onSubmit={onSubmit}>
        <Label className="sr-only" htmlFor="approved-domain">
          Domain
        </Label>
        <Input
          id="approved-domain"
          onChange={(event) => setDomain(event.target.value)}
          placeholder="acme.com"
          value={domain}
        />
        <Button
          disabled={save.isPending || !domain.trim()}
          type="submit"
          variant="outline"
        >
          Add domain
        </Button>
      </form>
    </section>
  );
}

export default function SecuritySettingsPage() {
  const { workspace, me, members } = useWorkspace();
  const role = members.find((entry) => entry.id === me.id)?.role ?? "";
  const canManage = role.startsWith("owner") || role.startsWith("admin");
  const methods = useSignInMethods().data;
  // How this session signed in, which has to stay allowed.
  const access = useQuery(
    orpc.workspaces.access.queryOptions({
      input: { workspaceId: workspace.id },
    })
  );
  const security = useQuery({
    ...orpc.workspaces.security.queryOptions({
      input: { workspaceId: workspace.id },
    }),
    enabled: canManage,
  });
  const offered = WORKSPACE_SIGN_IN_METHODS.filter(
    (method) => methods?.[SERVER_SWITCH[method]]
  );
  const current = access.data?.signInMethod ?? null;

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Security" />
      <div className="mx-auto grid w-full max-w-2xl gap-10 p-6">
        {canManage ? null : (
          <p className="text-muted-foreground text-sm">
            Only workspace owners and admins can change sign-in settings.
          </p>
        )}
        {canManage && security.data && methods ? (
          <>
            <AllowedMethods
              current={current}
              key={JSON.stringify(security.data.allowedMethods)}
              offered={offered}
              security={security.data}
            />
            <ApprovedDomains security={security.data} />
          </>
        ) : null}
        {canManage && !(security.data && methods) ? <Loader /> : null}
      </div>
    </div>
  );
}

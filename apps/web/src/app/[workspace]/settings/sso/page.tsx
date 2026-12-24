"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import { Textarea } from "@track0/ui/components/textarea";
import { CopyIcon, ShieldCheckIcon, ShieldIcon } from "lucide-react";
import type { FormEvent } from "react";
import { useState } from "react";
import { toast } from "sonner";

import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { authClient } from "@/lib/auth-client";
import { getServerUrl } from "@/lib/server-url";
import { useSignInMethods } from "@/lib/sign-in-methods";
import { useWorkspace } from "@/lib/workspace";

const PROVIDERS_KEY = ["sso", "providers"] as const;
/** Same prefix as the server's SSO_TOKEN_PREFIX. */
const TOKEN_PREFIX = "track0-sso";
const NOT_SLUG = /[^a-z0-9]+/gu;
const EDGE_DASHES = /^-+|-+$/gu;

interface Connection {
  domain: string;
  domainVerified: boolean;
  organizationId: string | null;
  providerId: string;
  spMetadataUrl: string;
  type: "oidc" | "saml";
}

/** Better Auth's routes on the API server, such as …/api/auth. */
const authBase = () => `${getServerUrl()}/api/auth`;

/** "acme-x7k2p9": readable, unique, and short enough for a DNS name. */
function newProviderId(slug: string) {
  const base =
    slug
      .toLowerCase()
      .replace(NOT_SLUG, "-")
      .replace(EDGE_DASHES, "")
      .slice(0, 24) || "sso";
  return `${base}-${crypto.randomUUID().slice(0, 6)}`;
}

function errorMessage(error: { message?: string; statusText?: string }) {
  return error.message || error.statusText || "Something went wrong";
}

function useConnections(workspaceId: string, enabled: boolean) {
  return useQuery({
    enabled,
    queryKey: [...PROVIDERS_KEY, workspaceId],
    queryFn: async () => {
      const { data, error } = await authClient.sso.providers();
      if (error) {
        throw new Error(errorMessage(error));
      }
      return (data.providers as Connection[]).filter(
        (provider) => provider.organizationId === workspaceId
      );
    },
  });
}

function CopyRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid gap-1">
      <span className="text-muted-foreground text-[11px]">{label}</span>
      <div className="flex items-center gap-2">
        <code className="bg-muted min-w-0 flex-1 truncate px-2 py-1 text-xs">
          {value}
        </code>
        <Button
          aria-label={`Copy ${label}`}
          onClick={async () => {
            await navigator.clipboard.writeText(value);
            toast.success("Copied");
          }}
          size="xs"
          variant="ghost"
        >
          <CopyIcon />
        </Button>
      </div>
    </div>
  );
}

/** What the identity provider's admin needs to set up track0 there. */
function ProviderSettings({ connection }: { connection: Connection }) {
  const base = authBase();
  if (connection.type === "oidc") {
    return (
      <CopyRow
        label="Redirect URI (add it to the app in your identity provider)"
        value={`${base}/sso/callback/${connection.providerId}`}
      />
    );
  }
  return (
    <>
      <CopyRow
        label="ACS URL (single sign-on URL)"
        value={`${base}/sso/saml2/sp/acs/${connection.providerId}`}
      />
      <CopyRow
        label="Entity ID (audience) and metadata URL"
        value={connection.spMetadataUrl}
      />
      <p className="text-muted-foreground text-[11px]">
        Send the person's email as the NameID (or an "email" attribute), and
        sign the assertions.
      </p>
    </>
  );
}

function DomainVerification({ connection }: { connection: Connection }) {
  const queryClient = useQueryClient();
  const [token, setToken] = useState<string | null>(null);
  const domains = connection.domain.split(",").map((entry) => entry.trim());
  const name = `_${TOKEN_PREFIX}-${connection.providerId}`;

  const showRecord = useMutation({
    mutationFn: async () => {
      const { data, error } = await authClient.sso.requestDomainVerification({
        providerId: connection.providerId,
      });
      if (error) {
        throw new Error(errorMessage(error));
      }
      return data.domainVerificationToken;
    },
    onSuccess: setToken,
    onError: (error) => toast.error(error.message),
  });
  const verify = useMutation({
    mutationFn: async () => {
      const { error } = await authClient.sso.verifyDomain({
        providerId: connection.providerId,
      });
      if (error) {
        throw new Error(errorMessage(error));
      }
    },
    onSuccess: () => {
      toast.success(`${connection.domain} is verified. SSO sign-in is on.`);
      queryClient.invalidateQueries({ queryKey: PROVIDERS_KEY });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <div className="grid gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
      <p className="text-xs">
        Prove that your company owns {connection.domain}: add this TXT record in
        its DNS, then press Verify. Until then nobody can sign in with this
        connection. Records can take a few minutes to show up.
      </p>
      {token ? (
        domains.map((domain) => (
          <div className="grid gap-2" key={domain}>
            <CopyRow label="Name" value={`${name}.${domain}`} />
            <CopyRow label="Value" value={`${name}=${token}`} />
          </div>
        ))
      ) : (
        <Button
          className="justify-self-start"
          disabled={showRecord.isPending}
          onClick={() => showRecord.mutate()}
          size="sm"
          variant="outline"
        >
          Show the DNS record
        </Button>
      )}
      <Button
        className="justify-self-start"
        disabled={verify.isPending}
        onClick={() => verify.mutate()}
        size="sm"
      >
        Verify
      </Button>
    </div>
  );
}

function ConnectionItem({ connection }: { connection: Connection }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: async () => {
      const { error } = await authClient.sso.deleteProvider({
        providerId: connection.providerId,
      });
      if (error) {
        throw new Error(errorMessage(error));
      }
    },
    onSuccess: () => {
      toast.success("SSO connection removed");
      queryClient.invalidateQueries({ queryKey: PROVIDERS_KEY });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <li className="grid gap-3 border-b py-4">
      <div className="flex items-center gap-3">
        {connection.domainVerified ? (
          <ShieldCheckIcon className="size-4 text-green-600" />
        ) : (
          <ShieldIcon className="text-muted-foreground size-4" />
        )}
        <div className="grid min-w-0 flex-1">
          <span className="truncate text-sm font-medium">
            {connection.domain}
          </span>
          <span className="text-muted-foreground text-xs">
            {connection.type === "saml" ? "SAML" : "OpenID Connect"} ·{" "}
            {connection.domainVerified ? "Verified" : "Domain not verified"}
          </span>
        </div>
        <Button
          aria-label={
            confirming
              ? `Click again to remove the connection for ${connection.domain}`
              : `Remove the connection for ${connection.domain}`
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
      </div>
      <ProviderSettings connection={connection} />
      {connection.domainVerified ? null : (
        <DomainVerification connection={connection} />
      )}
    </li>
  );
}

function AddConnectionForm() {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [type, setType] = useState<"oidc" | "saml">("saml");
  const [domain, setDomain] = useState("");
  const [entryPoint, setEntryPoint] = useState("");
  const [idpEntityId, setIdpEntityId] = useState("");
  const [certificate, setCertificate] = useState("");
  const [issuer, setIssuer] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");

  const add = useMutation({
    mutationFn: async () => {
      const providerId = newProviderId(workspace.slug);
      const metadataUrl = `${authBase()}/sso/saml2/sp/metadata?providerId=${providerId}`;
      const common = {
        providerId,
        organizationId: workspace.id,
        domain: domain.trim().toLowerCase(),
      };
      const { error } = await (type === "saml"
        ? authClient.sso.register({
            ...common,
            // For SAML this is track0's own entity ID, as the IdP sees it.
            issuer: metadataUrl,
            samlConfig: {
              entryPoint: entryPoint.trim(),
              cert: certificate.trim(),
              audience: metadataUrl,
              wantAssertionsSigned: true,
              idpMetadata: { entityID: idpEntityId.trim() },
              spMetadata: {},
            },
          })
        : authClient.sso.register({
            ...common,
            issuer: issuer.trim(),
            oidcConfig: {
              clientId: clientId.trim(),
              clientSecret: clientSecret.trim(),
              pkce: true,
            },
          }));
      if (error) {
        throw new Error(errorMessage(error));
      }
    },
    onSuccess: () => {
      toast.success("Connection added. Next, verify the domain.");
      setDomain("");
      setEntryPoint("");
      setIdpEntityId("");
      setCertificate("");
      setIssuer("");
      setClientId("");
      setClientSecret("");
      queryClient.invalidateQueries({ queryKey: PROVIDERS_KEY });
    },
    onError: (error) => toast.error(error.message),
  });

  const complete =
    domain.trim() &&
    (type === "saml"
      ? entryPoint.trim() && idpEntityId.trim() && certificate.trim()
      : issuer.trim() && clientId.trim() && clientSecret.trim());
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (complete) {
      add.mutate();
    }
  };

  return (
    <form className="grid gap-3" method="post" onSubmit={onSubmit}>
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium">New connection</span>
        <div className="ml-auto flex gap-1">
          <Button
            aria-pressed={type === "saml"}
            onClick={() => setType("saml")}
            size="xs"
            type="button"
            variant={type === "saml" ? "secondary" : "ghost"}
          >
            SAML
          </Button>
          <Button
            aria-pressed={type === "oidc"}
            onClick={() => setType("oidc")}
            size="xs"
            type="button"
            variant={type === "oidc" ? "secondary" : "ghost"}
          >
            OpenID Connect
          </Button>
        </div>
      </div>
      <div className="grid gap-1">
        <Label htmlFor="sso-domain">Email domain</Label>
        <Input
          id="sso-domain"
          onChange={(event) => setDomain(event.target.value)}
          placeholder="acme.com (separate several with commas)"
          value={domain}
        />
      </div>
      {type === "saml" ? (
        <>
          <div className="grid gap-1">
            <Label htmlFor="sso-entry-point">
              Identity provider sign-in URL
            </Label>
            <Input
              id="sso-entry-point"
              onChange={(event) => setEntryPoint(event.target.value)}
              placeholder="https://acme.okta.com/app/…/sso/saml"
              type="url"
              value={entryPoint}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="sso-idp-entity">
              Identity provider entity ID (issuer)
            </Label>
            <Input
              id="sso-idp-entity"
              onChange={(event) => setIdpEntityId(event.target.value)}
              placeholder="http://www.okta.com/exk…"
              value={idpEntityId}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="sso-cert">Signing certificate</Label>
            <Textarea
              className="font-mono"
              id="sso-cert"
              onChange={(event) => setCertificate(event.target.value)}
              placeholder="-----BEGIN CERTIFICATE-----"
              rows={5}
              value={certificate}
            />
          </div>
        </>
      ) : (
        <>
          <div className="grid gap-1">
            <Label htmlFor="sso-issuer">Issuer URL</Label>
            <Input
              id="sso-issuer"
              onChange={(event) => setIssuer(event.target.value)}
              placeholder="https://login.microsoftonline.com/…/v2.0"
              type="url"
              value={issuer}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="sso-client-id">Client ID</Label>
            <Input
              id="sso-client-id"
              onChange={(event) => setClientId(event.target.value)}
              value={clientId}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="sso-client-secret">Client secret</Label>
            <Input
              autoComplete="off"
              id="sso-client-secret"
              onChange={(event) => setClientSecret(event.target.value)}
              type="password"
              value={clientSecret}
            />
          </div>
        </>
      )}
      <Button
        className="justify-self-start"
        disabled={!complete || add.isPending}
        type="submit"
      >
        Add connection
      </Button>
    </form>
  );
}

export default function SsoSettingsPage() {
  const { workspace, me, members } = useWorkspace();
  const role = members.find((entry) => entry.id === me.id)?.role ?? "";
  const canManage = role.startsWith("owner") || role.startsWith("admin");
  const methods = useSignInMethods();
  const ssoOff = methods.data?.sso === false;
  const connections = useConnections(workspace.id, canManage && !ssoOff);

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Single sign-on" />
      {/* Its own scroll area, so the header stays put on a long page. */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid w-full max-w-2xl gap-6 p-6">
          <p className="text-muted-foreground text-xs">
            Let people at your company sign in to {workspace.name} through your
            identity provider (Okta, Microsoft Entra ID, Google Workspace,
            Keycloak and others) with SAML or OpenID Connect. Free, like
            everything in track0. Once your email domain is verified, anyone
            your identity provider lets in joins as a member, and the login
            page's "Sign in with SSO" takes them there. To remove someone,
            remove them in your identity provider as well as here.
          </p>

          {ssoOff ? (
            <p className="text-xs">
              SSO is turned off on this server. To use it, set AUTH_SSO=true in
              the server's environment and restart it.
            </p>
          ) : null}

          {canManage && !ssoOff ? (
            <>
              {connections.data ? (
                <ul className="grid border-t">
                  {connections.data.length === 0 ? (
                    <li className="text-muted-foreground py-4 text-xs">
                      No SSO connections yet.
                    </li>
                  ) : null}
                  {connections.data.map((connection) => (
                    <ConnectionItem
                      connection={connection}
                      key={connection.providerId}
                    />
                  ))}
                </ul>
              ) : (
                <Loader />
              )}
              <AddConnectionForm />
            </>
          ) : null}
          {canManage || ssoOff ? null : (
            <p className="text-xs">
              Only workspace owners and admins can set up single sign-on.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import {
  FingerprintIcon,
  KeyRoundIcon,
  MailIcon,
  MonitorSmartphoneIcon,
} from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useState } from "react";
import { toast } from "sonner";

import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { authClient } from "@/lib/auth-client";
import { useSignInMethods } from "@/lib/sign-in-methods";
import { describeDevice } from "@/lib/user-agent";

const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const timeFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** Better Auth's client answers { data, error }; this throws the error. */
async function unwrap<T>(
  request: Promise<{
    data: T | null;
    error: { message?: string; statusText: string } | null;
  }>
): Promise<T> {
  const { data, error } = await request;
  if (error) {
    throw new Error(error.message || error.statusText);
  }
  if (data === null) {
    throw new Error("The server sent nothing back");
  }
  return data;
}

/** Closing the browser's passkey prompt isn't worth an error message. */
const CANCELED = /cancel|abort|not allowed/iu;

const KEYS = {
  accounts: ["account", "accounts"],
  passkeys: ["account", "passkeys"],
  sessions: ["account", "sessions"],
} as const;

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-3">
      <div className="grid gap-1">
        <h2 className="text-sm font-medium">{title}</h2>
        <p className="text-muted-foreground text-xs">{description}</p>
      </div>
      {children}
    </section>
  );
}

function Row({
  icon,
  title,
  detail,
  children,
}: {
  icon: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="flex min-h-12 items-center gap-3 px-3 py-2">
      <span className="text-muted-foreground flex size-4 shrink-0 items-center [&_svg]:size-4">
        {icon}
      </span>
      <span className="grid min-w-0 flex-1">
        <span className="truncate text-sm">{title}</span>
        {detail ? (
          <span className="text-muted-foreground truncate text-xs">
            {detail}
          </span>
        ) : null}
      </span>
      {children}
    </li>
  );
}

const listClass = "divide-y rounded-lg border";

/** A button that asks for a second click before doing something final. */
function ConfirmButton({
  label,
  onConfirm,
  pending,
}: {
  /** Its text, before and while it asks for the second click. */
  label: (confirming: boolean) => string;
  onConfirm: () => void;
  pending: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <Button
      disabled={pending}
      onBlur={() => setConfirming(false)}
      onClick={() => {
        if (confirming) {
          onConfirm();
          return;
        }
        setConfirming(true);
      }}
      size="xs"
      variant={confirming ? "destructive" : "ghost"}
    >
      {label(confirming)}
    </Button>
  );
}

function Profile({ name, email }: { name: string; email: string }) {
  const [draft, setDraft] = useState(name);
  const save = useMutation({
    mutationFn: (value: string) =>
      unwrap(authClient.updateUser({ name: value })),
    onSuccess: () => toast.success("Saved your name"),
    onError: (error) => toast.error(error.message),
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (draft.trim()) {
      save.mutate(draft.trim());
    }
  };
  return (
    <Section
      description="How you appear on issues, comments and mentions."
      title="Profile"
    >
      <form className="grid gap-3" onSubmit={onSubmit}>
        <div className="grid gap-1.5">
          <Label htmlFor="account-name">Name</Label>
          <div className="flex gap-2">
            <Input
              autoComplete="name"
              id="account-name"
              maxLength={100}
              onChange={(event) => setDraft(event.target.value)}
              value={draft}
            />
            <Button
              disabled={
                save.isPending || !draft.trim() || draft.trim() === name
              }
              type="submit"
            >
              Save
            </Button>
          </div>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="account-email">Email</Label>
          <Input disabled id="account-email" value={email} />
        </div>
      </form>
    </Section>
  );
}

const SOCIAL = [
  { id: "google", name: "Google" },
  { id: "github", name: "GitHub" },
] as const;

/** Email codes, Google, GitHub and SSO, and which of them this account has. */
function WaysToSignIn({ email }: { email: string }) {
  const methods = useSignInMethods().data;
  const accounts = useQuery({
    queryKey: KEYS.accounts,
    queryFn: () => unwrap(authClient.listAccounts()),
  });
  const providers = new Set(accounts.data?.map((row) => row.providerId));
  const sso = accounts.data?.filter(
    (row) => !["credential", "google", "github"].includes(row.providerId)
  );

  const connect = (provider: "github" | "google") =>
    authClient.linkSocial({ provider, callbackURL: window.location.href });

  return (
    <Section
      description="Every way in leads to this one account, as long as it's under the same email."
      title="Ways to sign in"
    >
      {accounts.isPending ? (
        <Loader />
      ) : (
        <ul className={listClass}>
          {methods?.emailCode ? (
            <Row
              detail={`We email a one-time code to ${email}`}
              icon={<MailIcon />}
              title="Email code"
            />
          ) : null}
          {SOCIAL.filter((provider) => methods?.[provider.id]).map(
            (provider) => (
              <Row
                detail={
                  providers.has(provider.id)
                    ? "Connected"
                    : `Connect the ${provider.name} account for ${email}`
                }
                icon={<KeyRoundIcon />}
                key={provider.id}
                title={provider.name}
              >
                {providers.has(provider.id) ? null : (
                  <Button
                    onClick={() => connect(provider.id)}
                    size="xs"
                    variant="outline"
                  >
                    Connect
                  </Button>
                )}
              </Row>
            )
          )}
          {sso?.map((row) => (
            <Row
              detail="Through your workspace's identity provider"
              icon={<KeyRoundIcon />}
              key={row.id}
              title="Single sign-on"
            />
          ))}
        </ul>
      )}
    </Section>
  );
}

/** Face ID, Touch ID, Windows Hello and security keys. */
function Passkeys() {
  const queryClient = useQueryClient();
  const passkeys = useQuery({
    queryKey: KEYS.passkeys,
    queryFn: () => unwrap(authClient.passkey.listUserPasskeys()),
  });
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: KEYS.passkeys });
  const add = useMutation({
    mutationFn: async () => {
      // No name here: a name given to addPasskey also goes into the
      // passkey itself, which is what the device's passkey picker, iCloud
      // Keychain or a password manager shows. Left out, Better Auth uses
      // the account's email, which tells someone's accounts apart (work
      // and personal, say).
      const { data, error } = await authClient.passkey.addPasskey();
      if (error) {
        throw new Error(error.message || error.statusText);
      }
      // track0's own list names the device it was added on instead.
      if (data && "id" in data && typeof data.id === "string") {
        await unwrap(
          authClient.passkey.updatePasskey({
            id: data.id,
            name: describeDevice(navigator.userAgent),
          })
        );
      }
    },
    onSuccess: () => {
      toast.success("Added a passkey");
      refresh();
    },
    // Closing the browser's prompt isn't an error worth a message.
    onError: (error) => {
      if (!CANCELED.test(error.message)) {
        toast.error(error.message);
      }
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      unwrap(authClient.passkey.deletePasskey({ id })),
    onSuccess: () => {
      toast.success("Removed the passkey");
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  const supported =
    typeof window !== "undefined" && "PublicKeyCredential" in window;

  return (
    <Section
      description="Sign in with Face ID, Touch ID, Windows Hello or a security key instead of a code. A passkey stays on your device or in your password manager; track0 keeps only its public half."
      title="Passkeys"
    >
      {passkeys.isPending ? (
        <Loader />
      ) : (
        <>
          {passkeys.data?.length ? (
            <ul className={listClass}>
              {passkeys.data.map((row) => (
                <Row
                  detail={[
                    row.createdAt
                      ? `Added ${dateFormat.format(new Date(row.createdAt))}`
                      : null,
                    row.backedUp ? "Synced" : "On this device only",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  icon={<FingerprintIcon />}
                  key={row.id}
                  title={row.name || "Passkey"}
                >
                  <ConfirmButton
                    label={(confirming) => (confirming ? "Remove?" : "Remove")}
                    onConfirm={() => remove.mutate(row.id)}
                    pending={remove.isPending}
                  />
                </Row>
              ))}
            </ul>
          ) : null}
          <div>
            <Button
              disabled={!supported || add.isPending}
              onClick={() => add.mutate()}
              variant="outline"
            >
              <FingerprintIcon />
              {add.isPending ? "Waiting for your device..." : "Add a passkey"}
            </Button>
            {supported ? null : (
              <p className="text-muted-foreground mt-2 text-xs">
                This browser can't make passkeys.
              </p>
            )}
          </div>
        </>
      )}
    </Section>
  );
}

/** Where this account is signed in, with a way to sign each out. */
function Sessions({ currentToken }: { currentToken: string }) {
  const queryClient = useQueryClient();
  const sessions = useQuery({
    queryKey: KEYS.sessions,
    queryFn: () => unwrap(authClient.listSessions()),
  });
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: KEYS.sessions });
  const revoke = useMutation({
    mutationFn: (token: string) => unwrap(authClient.revokeSession({ token })),
    onSuccess: () => {
      toast.success("Signed that device out");
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  const revokeOthers = useMutation({
    mutationFn: () => unwrap(authClient.revokeOtherSessions()),
    onSuccess: () => {
      toast.success("Signed out everywhere else");
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  // This device first, then the most recently active.
  const rows = [...(sessions.data ?? [])].sort((a, b) => {
    if (a.token === currentToken) {
      return -1;
    }
    if (b.token === currentToken) {
      return 1;
    }
    return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
  });
  const others = rows.filter((row) => row.token !== currentToken);

  return (
    <Section
      description="Devices and browsers signed in to your account. Signing one out ends its session at once."
      title="Sessions"
    >
      {sessions.isPending ? (
        <Loader />
      ) : (
        <>
          <ul className={listClass}>
            {rows.map((row) => (
              <Row
                detail={[
                  row.token === currentToken
                    ? "This device"
                    : `Active ${timeFormat.format(new Date(row.updatedAt))}`,
                  row.ipAddress,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                icon={<MonitorSmartphoneIcon />}
                key={row.id}
                title={describeDevice(row.userAgent)}
              >
                {row.token === currentToken ? null : (
                  <ConfirmButton
                    label={(confirming) =>
                      confirming ? "Sign out?" : "Sign out"
                    }
                    onConfirm={() => revoke.mutate(row.token)}
                    pending={revoke.isPending}
                  />
                )}
              </Row>
            ))}
          </ul>
          {others.length > 0 ? (
            <div>
              <Button
                disabled={revokeOthers.isPending}
                onClick={() => revokeOthers.mutate()}
                variant="outline"
              >
                Sign out of all other devices
              </Button>
            </div>
          ) : null}
        </>
      )}
    </Section>
  );
}

export default function AccountPage() {
  const session = authClient.useSession();
  const methods = useSignInMethods().data;
  if (!session.data) {
    return <Loader />;
  }
  const { user, session: current } = session.data;
  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Account" />
      <div className="mx-auto grid w-full max-w-2xl gap-10 p-6">
        <Profile email={user.email} key={user.name} name={user.name} />
        <WaysToSignIn email={user.email} />
        {methods?.passkey ? <Passkeys /> : null}
        <Sessions currentToken={current.token} />
      </div>
    </div>
  );
}

"use client";

import { Button } from "@track0/ui/components/button";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import { useSearchParams } from "next/navigation";
import type { FormEvent } from "react";
import { Suspense, useEffect, useState } from "react";

import EmailCodeForm, {
  EmailLinkSignIn,
  readSignInLink,
  sendCode,
  takeNextAfterLink,
} from "@/components/email-code-form";
import Loader from "@/components/loader";
import {
  PasskeySignInButton,
  usePasskeyAutofill,
} from "@/components/passkey-sign-in";
import SocialSignIn, { socialErrorMessage } from "@/components/social-sign-in";
import SsoSignInForm, { ssoErrorMessage } from "@/components/sso-sign-in-form";
import { safeNextPath } from "@/lib/redirect";
import { listMethods } from "@/lib/sign-in-labels";
import type { SignInMethods } from "@/lib/sign-in-methods";
import { useSignInMethods } from "@/lib/sign-in-methods";

function ErrorNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-destructive mb-5 text-center text-sm" role="alert">
      {children}
    </p>
  );
}

/**
 * Every way in, on one screen. There's no separate sign-up: the first
 * sign-in with an email makes the account, whichever way it's done.
 */
function SignInOptions({
  methods,
  next,
  email,
  onEmailChange,
  onCodeSent,
  onSso,
}: {
  methods: SignInMethods;
  next: string;
  email: string;
  onEmailChange: (email: string) => void;
  onCodeSent: () => void;
  onSso: () => void;
}) {
  const [sending, setSending] = useState(false);
  const hasSocial = methods.google || methods.github;
  usePasskeyAutofill(methods.passkey, next);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setSending(true);
    const sent = await sendCode(email.trim(), next);
    setSending(false);
    if (sent) {
      onCodeSent();
    }
  };

  return (
    <>
      <h1 className="mb-6 text-center text-xl font-semibold">
        Continue to track0
      </h1>
      <SocialSignIn methods={methods} next={next} />
      {hasSocial && methods.emailCode ? (
        <div className="text-muted-foreground my-4 flex items-center gap-3 text-xs">
          <span className="bg-border h-px flex-1" />
          or
          <span className="bg-border h-px flex-1" />
        </div>
      ) : null}
      {methods.emailCode ? (
        <form className="grid gap-2" method="post" onSubmit={onSubmit}>
          <Label className="sr-only" htmlFor="email">
            Email
          </Label>
          <Input
            // "webauthn" lets the browser offer saved passkeys here too.
            autoComplete="email webauthn"
            className="h-10"
            id="email"
            onChange={(event) => onEmailChange(event.target.value)}
            placeholder="Your email address"
            required
            type="email"
            value={email}
          />
          <Button className="h-10 w-full" disabled={sending} type="submit">
            {sending ? "Sending a code..." : "Continue with email"}
          </Button>
        </form>
      ) : null}
      {methods.sso || methods.passkey ? (
        <div className="mt-4 grid justify-items-center">
          {methods.sso ? (
            <Button
              className="text-muted-foreground"
              onClick={onSso}
              variant="link"
            >
              Use single sign-on (SSO)
            </Button>
          ) : null}
          {methods.passkey ? <PasskeySignInButton next={next} /> : null}
        </div>
      ) : null}
    </>
  );
}

/**
 * The methods to offer: all the server's, or, when a workspace sent the
 * person here, only those it accepts.
 */
function onlyAskedFor(
  methods: SignInMethods,
  askedFor: readonly string[]
): SignInMethods {
  if (askedFor.length === 0) {
    return methods;
  }
  return {
    ...methods,
    emailCode: methods.emailCode && askedFor.includes("email-code"),
    google: methods.google && askedFor.includes("google"),
    github: methods.github && askedFor.includes("github"),
    passkey: methods.passkey && askedFor.includes("passkey"),
    sso: methods.sso && askedFor.includes("sso"),
  };
}

function LoginForms() {
  const params = useSearchParams();
  const methods = useSignInMethods();
  // A sign-in that failed comes back here with ?error=. Google and GitHub
  // add ?method=social; anything else came back from SSO.
  const error = params.get("error");
  const isSocial = params.get("method") === "social";
  const [step, setStep] = useState<"options" | "code" | "sso">("options");
  const [email, setEmail] = useState("");
  const next = safeNextPath(params.get("next"));
  // Opened from the link in a code email (read after the first render,
  // since the part after "#" exists only in the browser).
  const [link, setLink] = useState<{ code: string; email: string } | null>(
    null
  );
  useEffect(() => setLink(readSignInLink()), []);

  if (methods.isPending) {
    return <Loader />;
  }
  if (!methods.data) {
    return (
      <ErrorNote>
        Couldn't reach the track0 server. Check it's running, then reload.
      </ErrorNote>
    );
  }
  const goBack = () => setStep("options");

  if (link) {
    return (
      <EmailLinkSignIn
        code={link.code}
        email={link.email}
        onBack={() => setLink(null)}
        // Back to the page that asked for the code, which may be another tab's.
        onSignedIn={() =>
          window.location.assign(safeNextPath(takeNextAfterLink() ?? next))
        }
      />
    );
  }

  if (step === "sso") {
    return <SsoSignInForm next={next} onBack={goBack} />;
  }
  if (step === "code") {
    return (
      <EmailCodeForm
        codeInLog={methods.data.emailPassword}
        email={email.trim()}
        next={next}
        onBack={goBack}
        // A full page load, so every cached query starts from the new session.
        onSignedIn={() => window.location.assign(next)}
      />
    );
  }
  // Sent here by a workspace that allows only some ways in.
  const askedBy = params.get("workspace");
  const askedFor = params.get("methods")?.split(",").filter(Boolean) ?? [];
  return (
    <>
      {askedBy && askedFor.length > 0 ? (
        <p className="bg-muted mb-5 rounded-md px-3 py-2 text-center text-sm">
          {askedBy} asks you to sign in with {listMethods(askedFor)}.
        </p>
      ) : null}
      {error ? (
        <ErrorNote>
          {isSocial ? socialErrorMessage(error) : ssoErrorMessage(error)}
        </ErrorNote>
      ) : null}
      <SignInOptions
        email={email}
        methods={onlyAskedFor(methods.data, askedFor)}
        next={next}
        onCodeSent={() => setStep("code")}
        onEmailChange={setEmail}
        onSso={() => setStep("sso")}
      />
    </>
  );
}

export default function LoginPage() {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center p-4">
      <p className="mb-8 font-mono text-sm font-semibold">track0</p>
      <div className="w-full max-w-xs">
        <Suspense>
          <LoginForms />
        </Suspense>
      </div>
    </main>
  );
}

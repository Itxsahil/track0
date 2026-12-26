"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import Loader from "@/components/loader";
import SignInForm from "@/components/sign-in-form";
import SignUpForm from "@/components/sign-up-form";
import { socialErrorMessage } from "@/components/social-sign-in";
import SsoSignInForm, { ssoErrorMessage } from "@/components/sso-sign-in-form";
import { safeNextPath } from "@/lib/redirect";
import { useSignInMethods } from "@/lib/sign-in-methods";

function ErrorNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="mx-auto mt-6 max-w-md px-6 text-center text-xs text-red-500">
      {children}
    </p>
  );
}

function LoginForms() {
  const params = useSearchParams();
  const methods = useSignInMethods();
  // A sign-in that failed comes back here with ?error=. Google and GitHub
  // add ?method=social; anything else came back from SSO.
  const error = params.get("error");
  const socialError = params.get("method") === "social" ? error : null;
  const ssoError = socialError ? null : error;
  const [mode, setMode] = useState<"password" | "signup" | "sso">(
    ssoError ? "sso" : "password"
  );
  const next = safeNextPath(params.get("next"));
  // A full page load, so every cached query starts from the new session.
  const onSignedIn = () => window.location.assign(next);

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
  const on = methods.data;

  if (mode === "sso" && on.sso) {
    return (
      <>
        {ssoError ? <ErrorNote>{ssoErrorMessage(ssoError)}</ErrorNote> : null}
        <SsoSignInForm next={next} onBack={() => setMode("password")} />
      </>
    );
  }
  if (mode === "signup" && on.emailPassword) {
    return (
      <SignUpForm
        methods={on}
        next={next}
        onSignedIn={onSignedIn}
        onSwitchToSignIn={() => setMode("password")}
      />
    );
  }
  return (
    <>
      {socialError ? (
        <ErrorNote>{socialErrorMessage(socialError)}</ErrorNote>
      ) : null}
      <SignInForm
        methods={on}
        next={next}
        onSignedIn={onSignedIn}
        onSwitchToSignUp={() => setMode("signup")}
        onSwitchToSso={() => setMode("sso")}
      />
    </>
  );
}

export default function LoginPage() {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center p-4">
      <p className="mb-2 font-mono text-sm font-semibold">track0</p>
      <Suspense>
        <LoginForms />
      </Suspense>
    </main>
  );
}

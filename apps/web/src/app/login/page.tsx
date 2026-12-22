"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import SignInForm from "@/components/sign-in-form";
import SignUpForm from "@/components/sign-up-form";
import SsoSignInForm, { ssoErrorMessage } from "@/components/sso-sign-in-form";
import { safeNextPath } from "@/lib/redirect";

function LoginForms() {
  const params = useSearchParams();
  // An SSO sign-in that failed comes back here with ?error=.
  const ssoError = params.get("error");
  const [mode, setMode] = useState<"password" | "signup" | "sso">(
    ssoError ? "sso" : "password"
  );
  const next = safeNextPath(params.get("next"));
  // A full page load, so every cached query starts from the new session.
  const onSignedIn = () => window.location.assign(next);

  if (mode === "sso") {
    return (
      <>
        {ssoError ? (
          <p className="mx-auto mt-6 max-w-md px-6 text-center text-xs text-red-500">
            {ssoErrorMessage(ssoError)}
          </p>
        ) : null}
        <SsoSignInForm next={next} onBack={() => setMode("password")} />
      </>
    );
  }
  return mode === "password" ? (
    <SignInForm
      onSignedIn={onSignedIn}
      onSwitchToSignUp={() => setMode("signup")}
      onSwitchToSso={() => setMode("sso")}
    />
  ) : (
    <SignUpForm
      onSignedIn={onSignedIn}
      onSwitchToSignIn={() => setMode("password")}
    />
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

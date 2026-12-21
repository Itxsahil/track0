"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import SignInForm from "@/components/sign-in-form";
import SignUpForm from "@/components/sign-up-form";
import { safeNextPath } from "@/lib/redirect";

function LoginForms() {
  const [showSignIn, setShowSignIn] = useState(true);
  const next = safeNextPath(useSearchParams().get("next"));
  // A full page load, so every cached query starts from the new session.
  const onSignedIn = () => window.location.assign(next);

  return showSignIn ? (
    <SignInForm
      onSignedIn={onSignedIn}
      onSwitchToSignUp={() => setShowSignIn(false)}
    />
  ) : (
    <SignUpForm
      onSignedIn={onSignedIn}
      onSwitchToSignIn={() => setShowSignIn(true)}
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

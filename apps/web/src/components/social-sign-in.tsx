"use client";

import { Button } from "@track0/ui/components/button";
import { useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import type { SignInMethods } from "@/lib/sign-in-methods";

type Provider = "github" | "google";

const NAMES: Record<Provider, string> = { github: "GitHub", google: "Google" };

/** Why a Google or GitHub sign-in came back without a session. */
export function socialErrorMessage(code: string) {
  if (code === "account_not_linked") {
    // The provider hasn't verified the email, or the account was made
    // before every way in proved it (an old password account).
    return "We couldn't add that sign-in to your account yet. Continue with email once to confirm your address, then try again. (GitHub also needs the email verified on GitHub.)";
  }
  if (code === "email_not_found") {
    return "GitHub didn't share an email address. Make one public or primary in your GitHub settings, then try again.";
  }
  if (code === "THROWAWAY_EMAIL") {
    return "Throwaway email addresses can't be used for track0. Sign in with your work or personal email.";
  }
  return "Signing in didn't finish. Try again.";
}

function GoogleMark() {
  return (
    <svg aria-hidden="true" className="size-4" viewBox="0 0 24 24">
      <path
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1z"
        fill="#4285F4"
      />
      <path
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23z"
        fill="#34A853"
      />
      <path
        d="M5.84 14.1A6.6 6.6 0 0 1 5.5 12c0-.73.13-1.44.34-2.1V7.06H2.18A11 11 0 0 0 1 12c0 1.78.43 3.45 1.18 4.94l3.66-2.84z"
        fill="#FBBC05"
      />
      <path
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15A10.96 10.96 0 0 0 12 1 11 11 0 0 0 2.18 7.06l3.66 2.84C6.71 7.31 9.14 5.38 12 5.38z"
        fill="#EA4335"
      />
    </svg>
  );
}

function GitHubMark() {
  return (
    <svg
      aria-hidden="true"
      className="size-4"
      fill="currentColor"
      viewBox="0 0 24 24"
    >
      <path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.04 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.58.23 2.75.11 3.04.74.81 1.19 1.83 1.19 3.09 0 4.41-2.69 5.38-5.26 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5z" />
    </svg>
  );
}

/**
 * "Continue with Google" and "Continue with GitHub", for the ones the
 * server has on. Signing in this way also signs someone up the first
 * time. The browser leaves for the provider and comes back to `next`.
 */
export default function SocialSignIn({
  methods,
  next,
}: {
  methods: SignInMethods;
  next: string;
}) {
  const [pending, setPending] = useState<Provider | null>(null);
  const providers = (["google", "github"] as const).filter(
    (provider) => methods[provider]
  );
  if (providers.length === 0) {
    return null;
  }

  const start = async (provider: Provider) => {
    setPending(provider);
    const { origin } = window.location;
    const { error } = await authClient.signIn.social({
      provider,
      callbackURL: new URL(next, origin).toString(),
      // ?method=social, so the login page reads the error Better Auth adds
      // as this kind of sign-in's and not SSO's.
      errorCallbackURL: new URL(
        `/login?method=social&next=${encodeURIComponent(next)}`,
        origin
      ).toString(),
    });
    // On success the browser is already on its way to the provider.
    if (error) {
      setPending(null);
      toast.error(error.message || error.statusText);
    }
  };

  return (
    <div className="grid gap-2">
      {providers.map((provider) => (
        <Button
          className="h-10 w-full gap-2"
          disabled={pending !== null}
          key={provider}
          onClick={() => start(provider)}
          type="button"
          variant="outline"
        >
          {provider === "google" ? <GoogleMark /> : <GitHubMark />}
          {pending === provider
            ? "Redirecting..."
            : `Continue with ${NAMES[provider]}`}
        </Button>
      ))}
    </div>
  );
}

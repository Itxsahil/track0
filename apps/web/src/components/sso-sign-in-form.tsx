import { Button } from "@track0/ui/components/button";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import type { FormEvent } from "react";
import { useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";

/** Why an SSO sign-in came back without a session, in plain words. */
export function ssoErrorMessage(code: string) {
  if (code === "email_domain_mismatch") {
    return "Your identity provider signed you in with an email outside your company's domain.";
  }
  if (code === "account_not_linked") {
    return "That email already has a track0 account that SSO can't sign in to. Sign in another way.";
  }
  return "Single sign-on didn't finish. Try again, or ask your workspace admin.";
}

/**
 * Signs in through the identity provider of the workspace that verified
 * the email's domain. The browser leaves for the provider and comes back
 * to `next`.
 */
export default function SsoSignInForm({
  next,
  onBack,
}: {
  next: string;
  onBack: () => void;
}) {
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!email.trim()) {
      return;
    }
    setPending(true);
    const { origin } = window.location;
    const { error } = await authClient.signIn.sso({
      email: email.trim(),
      callbackURL: new URL(next, origin).toString(),
      errorCallbackURL: new URL(
        `/login?next=${encodeURIComponent(next)}`,
        origin
      ).toString(),
    });
    // On success the browser is already on its way to the provider.
    if (error) {
      setPending(false);
      toast.error(error.message || error.statusText);
    }
  };

  return (
    <div>
      <h1 className="mb-2 text-center text-xl font-semibold">Single sign-on</h1>
      <p className="text-muted-foreground mb-6 text-center text-sm">
        Use your work email. Your company's identity provider signs you in.
      </p>
      <form className="grid gap-2" method="post" onSubmit={onSubmit}>
        <Label className="sr-only" htmlFor="sso-email">
          Work email
        </Label>
        <Input
          autoComplete="email"
          autoFocus
          className="h-10"
          id="sso-email"
          onChange={(event) => setEmail(event.target.value)}
          placeholder="Your work email"
          type="email"
          value={email}
        />
        <Button
          className="h-10 w-full"
          disabled={!email.trim() || pending}
          type="submit"
        >
          {pending ? "Redirecting..." : "Continue"}
        </Button>
      </form>
      <div className="mt-4 text-center">
        <Button onClick={onBack} variant="link">
          Back
        </Button>
      </div>
    </div>
  );
}

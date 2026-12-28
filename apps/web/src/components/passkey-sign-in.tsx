"use client";

import { Button } from "@track0/ui/components/button";
import { FingerprintIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";

/** Closing the browser's passkey prompt isn't worth an error message. */
const CANCELED = /cancel|abort|not allowed/iu;

/**
 * Offers saved passkeys in the email field's autofill (the field needs
 * autoComplete "webauthn"), where the browser supports it. Picking one
 * signs in and goes to `next`.
 */
export function usePasskeyAutofill(enabled: boolean, next: string) {
  useEffect(() => {
    if (
      !enabled ||
      typeof PublicKeyCredential === "undefined" ||
      !PublicKeyCredential.isConditionalMediationAvailable
    ) {
      return;
    }
    let active = true;
    PublicKeyCredential.isConditionalMediationAvailable().then(
      async (available) => {
        if (!(available && active)) {
          return;
        }
        const { error } = await authClient.signIn.passkey({ autoFill: true });
        if (active && !error) {
          window.location.assign(next);
        }
      }
    );
    return () => {
      active = false;
    };
  }, [enabled, next]);
}

/** Signs in with a passkey the person added in their account settings. */
export function PasskeySignInButton({ next }: { next: string }) {
  const [pending, setPending] = useState(false);
  const onClick = async () => {
    setPending(true);
    const { error } = await authClient.signIn.passkey();
    if (error) {
      setPending(false);
      const message = error.message || error.statusText;
      if (!CANCELED.test(message)) {
        toast.error(message);
      }
      return;
    }
    window.location.assign(next);
  };
  return (
    <Button
      className="text-muted-foreground"
      disabled={pending}
      onClick={onClick}
      variant="link"
    >
      <FingerprintIcon />
      {pending ? "Waiting for your passkey..." : "Sign in with a passkey"}
    </Button>
  );
}

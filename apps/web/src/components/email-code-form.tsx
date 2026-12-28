import { Button } from "@track0/ui/components/button";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import type { FormEvent } from "react";
import { useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";

const CODE_LENGTH = 6;
const NOT_DIGITS = /\D/gu;

interface AuthError {
  code?: string;
  message?: string;
  statusText: string;
}

const messageOf = (error: AuthError) => error.message || error.statusText;

const LINK_SPENT =
  "This link was already used or has expired. Sign in another way to get a new one.";

/** Why a code didn't sign in, in plain words. */
function codeErrorMessage(error: AuthError, fromLink: boolean) {
  const spent = ["INVALID_OTP", "OTP_EXPIRED", "TOO_MANY_ATTEMPTS"];
  if (fromLink && error.code && spent.includes(error.code)) {
    // A link carries the right code, so it was used up, not mistyped.
    return LINK_SPENT;
  }
  if (error.code === "INVALID_OTP") {
    return "That code isn't right. Check the newest email and try again.";
  }
  if (error.code === "OTP_EXPIRED") {
    return "That code has expired. Send a new one.";
  }
  if (error.code === "TOO_MANY_ATTEMPTS") {
    return "Too many tries with that code. Send a new one.";
  }
  return messageOf(error);
}

/** Where to go after signing in with the link in the email. */
const NEXT_KEY = "track0:after-sign-in";

/**
 * Emails a sign-in code, remembering `next` for the email's link, which
 * may be opened in another tab. Returns false, after saying why, if it can't.
 */
export async function sendCode(email: string, next?: string) {
  const { error } = await authClient.emailOtp.sendVerificationOtp({
    email,
    type: "sign-in",
  });
  if (error) {
    toast.error(messageOf(error));
    return false;
  }
  if (next) {
    try {
      localStorage.setItem(NEXT_KEY, next);
    } catch {
      // Storage off: the link signs in and opens the home page instead.
    }
  }
  return true;
}

/** Where the page that sent the code wanted to go, once, if it said. */
export function takeNextAfterLink(): string | null {
  try {
    const next = localStorage.getItem(NEXT_KEY);
    localStorage.removeItem(NEXT_KEY);
    return next;
  } catch {
    return null;
  }
}

/**
 * The email and code from the link in a code email, which come after the
 * "#" (see signInLink on the server). Takes them out of the address bar,
 * so they aren't left in the history or shared with the page's address.
 */
export function readSignInLink(): { code: string; email: string } | null {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const email = params.get("email");
  const code = params.get("code");
  if (!(email && code)) {
    return null;
  }
  window.history.replaceState(
    null,
    "",
    window.location.pathname + window.location.search
  );
  return { email, code };
}

/**
 * True while the account still has the name the server gave it from the
 * email ("ada" for ada@example.com, see nameFromEmail): someone new by
 * email who hasn't said their name yet, whenever and wherever they sign in.
 */
async function needsName() {
  const { data } = await authClient.getSession();
  if (!data) {
    return false;
  }
  const { name, email } = data.user;
  return name === (email.split("@")[0] || email);
}

/** Asks someone new what to call them; Google and GitHub already say. */
function NameForm({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    const { error } = await authClient.updateUser({ name: name.trim() });
    if (error) {
      setPending(false);
      toast.error(messageOf(error));
      return;
    }
    onDone();
  };

  return (
    <form className="grid gap-3" method="post" onSubmit={onSubmit}>
      <h1 className="mb-3 text-center text-xl font-semibold">
        What's your name?
      </h1>
      <Label className="sr-only" htmlFor="name">
        Name
      </Label>
      <Input
        autoComplete="name"
        autoFocus
        className="h-10"
        id="name"
        maxLength={100}
        onChange={(event) => setName(event.target.value)}
        placeholder="Your name"
        value={name}
      />
      <Button
        className="h-10 w-full"
        disabled={!name.trim() || pending}
        type="submit"
      >
        Continue
      </Button>
    </form>
  );
}

/** Signs in with a code; a new account is first asked its name. */
function useCodeSignIn(email: string, fromLink = false) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [askName, setAskName] = useState(false);

  /** Resolves to "signed-in", "ask-name" or "failed". */
  const signIn = async (otp: string) => {
    setPending(true);
    setError(null);
    const result = await authClient.signIn.emailOtp({ email, otp });
    if (result.error) {
      setPending(false);
      setError(codeErrorMessage(result.error, fromLink));
      return "failed" as const;
    }
    if (await needsName()) {
      setAskName(true);
      return "ask-name" as const;
    }
    return "signed-in" as const;
  };

  return { askName, error, pending, setError, signIn };
}

/**
 * The page the link in a code email opens. One click signs in: an email
 * scanner that opens links can't use the code up by itself.
 */
export function EmailLinkSignIn({
  email,
  code,
  onBack,
  onSignedIn,
}: {
  email: string;
  code: string;
  onBack: () => void;
  onSignedIn: () => void;
}) {
  const { askName, error, pending, signIn } = useCodeSignIn(email, true);

  const onContinue = async () => {
    if ((await signIn(code)) === "signed-in") {
      onSignedIn();
    }
  };

  if (askName) {
    return <NameForm onDone={onSignedIn} />;
  }
  return (
    <div className="grid gap-3">
      <h1 className="text-center text-xl font-semibold">Sign in to track0</h1>
      <p className="text-muted-foreground mb-3 text-center text-sm">
        Continue as{" "}
        <span className="text-foreground font-medium break-all">{email}</span>
      </p>
      <Button
        autoFocus
        className="h-10 w-full"
        disabled={pending}
        onClick={onContinue}
      >
        {pending ? "Signing in..." : "Continue"}
      </Button>
      {error ? (
        <p className="text-destructive text-center text-xs" role="alert">
          {error}
        </p>
      ) : null}
      <Button disabled={pending} onClick={onBack} variant="link">
        Sign in another way
      </Button>
    </div>
  );
}

/** Takes the code from the email. The last digit signs in by itself. */
export default function EmailCodeForm({
  email,
  codeInLog,
  next,
  onBack,
  onSignedIn,
}: {
  email: string;
  /** Development: the server also prints the code. */
  codeInLog: boolean;
  /** Where the email's link goes after signing in. */
  next: string;
  onBack: () => void;
  onSignedIn: () => void;
}) {
  const [code, setCode] = useState("");
  const { askName, error, pending, setError, signIn } = useCodeSignIn(email);

  const submit = async (otp: string) => {
    const outcome = await signIn(otp);
    if (outcome === "failed") {
      setCode("");
    } else if (outcome === "signed-in") {
      onSignedIn();
    }
  };

  const onChange = (value: string) => {
    const digits = value.replace(NOT_DIGITS, "").slice(0, CODE_LENGTH);
    setCode(digits);
    if (digits.length === CODE_LENGTH) {
      submit(digits);
    }
  };

  const resend = async () => {
    setCode("");
    setError(null);
    if (await sendCode(email, next)) {
      toast.success("We sent you a new code");
    }
  };

  if (askName) {
    return <NameForm onDone={onSignedIn} />;
  }
  return (
    <div className="grid gap-3">
      <h1 className="text-center text-xl font-semibold">Check your email</h1>
      <p className="text-muted-foreground mb-3 text-center text-sm">
        Enter the code we sent to{" "}
        <span className="text-foreground font-medium break-all">{email}</span>
      </p>
      <Label className="sr-only" htmlFor="code">
        Code
      </Label>
      <Input
        aria-describedby={error ? "code-error" : undefined}
        aria-invalid={error !== null}
        autoComplete="one-time-code"
        autoFocus
        className="h-12 text-center font-mono text-xl tracking-[0.4em] md:text-xl"
        id="code"
        inputMode="numeric"
        onChange={(event) => onChange(event.target.value)}
        placeholder="000000"
        readOnly={pending}
        value={code}
      />
      {error ? (
        <p
          className="text-destructive text-center text-xs"
          id="code-error"
          role="alert"
        >
          {error}
        </p>
      ) : null}
      {codeInLog ? (
        <p className="text-muted-foreground text-center text-xs">
          Development: the code is also in the server's log.
        </p>
      ) : null}
      <div className="flex justify-center gap-2">
        <Button disabled={pending} onClick={onBack} variant="link">
          Back
        </Button>
        <Button disabled={pending} onClick={resend} variant="link">
          Send a new code
        </Button>
      </div>
    </div>
  );
}

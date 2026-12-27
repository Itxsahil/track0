import { Button } from "@track0/ui/components/button";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import type { FormEvent } from "react";
import { useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";

const CODE_LENGTH = 6;
const NOT_DIGITS = /\D/gu;
/** An account this much older (ms) than its session isn't a new one. */
const NEW_ACCOUNT_MS = 10_000;

interface AuthError {
  code?: string;
  message?: string;
  statusText: string;
}

const messageOf = (error: AuthError) => error.message || error.statusText;

/** Why a code didn't sign in, in plain words. */
function codeErrorMessage(error: AuthError) {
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

/** Emails a sign-in code. Returns false, after saying why, if it can't. */
export async function sendCode(email: string) {
  const { error } = await authClient.emailOtp.sendVerificationOtp({
    email,
    type: "sign-in",
  });
  if (error) {
    toast.error(messageOf(error));
  }
  return !error;
}

/** True when the sign-in that just finished also made the account. */
async function isNewAccount() {
  const { data } = await authClient.getSession();
  return (
    data !== null &&
    new Date(data.session.createdAt).getTime() -
      new Date(data.user.createdAt).getTime() <
      NEW_ACCOUNT_MS
  );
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

/** Takes the code from the email. The last digit signs in by itself. */
export default function EmailCodeForm({
  email,
  codeInLog,
  onBack,
  onSignedIn,
}: {
  email: string;
  /** Development: the server also prints the code. */
  codeInLog: boolean;
  onBack: () => void;
  onSignedIn: () => void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [askName, setAskName] = useState(false);

  const signIn = async (otp: string) => {
    setPending(true);
    setError(null);
    const result = await authClient.signIn.emailOtp({ email, otp });
    if (result.error) {
      setPending(false);
      setCode("");
      setError(codeErrorMessage(result.error));
      return;
    }
    if (await isNewAccount()) {
      setAskName(true);
      return;
    }
    onSignedIn();
  };

  const onChange = (value: string) => {
    const digits = value.replace(NOT_DIGITS, "").slice(0, CODE_LENGTH);
    setCode(digits);
    if (digits.length === CODE_LENGTH) {
      signIn(digits);
    }
  };

  const resend = async () => {
    setCode("");
    setError(null);
    if (await sendCode(email)) {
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

"use client";

import { useQuery } from "@tanstack/react-query";

import { getServerUrl } from "@/lib/server-url";

/** The sign-in methods the server has switched on (see AUTH_* in its env). */
export interface SignInMethods {
  /** A sign-in code sent by email. */
  emailCode: boolean;
  /** Email and password through the API: development servers only. */
  emailPassword: boolean;
  github: boolean;
  google: boolean;
  /** Passkeys, for people who added one in account settings. */
  passkey: boolean;
  sso: boolean;
}

function isSignInMethods(value: unknown): value is SignInMethods {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  return [
    "emailCode",
    "emailPassword",
    "github",
    "google",
    "passkey",
    "sso",
  ].every(
    (key) => key in value && typeof Reflect.get(value, key) === "boolean"
  );
}

async function fetchSignInMethods(): Promise<SignInMethods> {
  const response = await fetch(`${getServerUrl()}/api/sign-in-methods`);
  if (!response.ok) {
    throw new Error(`Couldn't load the sign-in options (${response.status})`);
  }
  const body: unknown = await response.json();
  if (!isSignInMethods(body)) {
    throw new Error("The server sent unexpected sign-in options");
  }
  return body;
}

/** The server's sign-in methods. They change only when it restarts. */
export function useSignInMethods() {
  return useQuery({
    queryKey: ["sign-in-methods"],
    queryFn: fetchSignInMethods,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

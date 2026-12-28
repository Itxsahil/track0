/** The ways in a workspace can allow, as Settings → Security names them. */
export const WORKSPACE_SIGN_IN_METHODS = [
  "email-code",
  "google",
  "github",
  "passkey",
  "sso",
] as const;
export type WorkspaceSignInMethod = (typeof WORKSPACE_SIGN_IN_METHODS)[number];

/** Same as the server's SIGN_IN_METHOD_NOT_ALLOWED. */
export const SIGN_IN_METHOD_NOT_ALLOWED = "SIGN_IN_METHOD_NOT_ALLOWED";

export const SIGN_IN_METHOD_NAMES: Record<string, string> = {
  "email-code": "Email code",
  google: "Google",
  github: "GitHub",
  passkey: "Passkey",
  sso: "Single sign-on (SSO)",
  password: "Email and password",
};

/** "Google or SSO", for "Northwind asks you to sign in with …". */
export function listMethods(methods: readonly string[]) {
  const names = methods.map((method) => SIGN_IN_METHOD_NAMES[method] ?? method);
  if (names.length <= 1) {
    return names.join("");
  }
  return `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

/** True for an API error that says this sign-in can't open the workspace. */
export function isSignInMethodError(error: unknown) {
  if (typeof error !== "object" || error === null || !("data" in error)) {
    return false;
  }
  const { data } = error;
  return (
    typeof data === "object" &&
    data !== null &&
    "reason" in data &&
    data.reason === SIGN_IN_METHOD_NOT_ALLOWED
  );
}

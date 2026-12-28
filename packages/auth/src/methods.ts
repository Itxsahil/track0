import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";

/**
 * Which ways of signing in a server offers: a code sent by email, Google,
 * GitHub and SSO, each switched on or off in the server's environment.
 * All of them prove who owns the email. Email and password doesn't, so
 * it's for development only: the API takes it for test accounts, but the
 * login page doesn't offer it.
 */
export interface SignInConfig {
  /** A code sent by email. On unless set to false; needs email set up. */
  AUTH_EMAIL?: boolean;
  /** GitHub. Off unless set to true; needs the two GitHub keys. */
  AUTH_GITHUB?: boolean;
  /** Google. Off unless set to true; needs the two Google keys. */
  AUTH_GOOGLE?: boolean;
  /** Passkeys, added in account settings. On unless set to false. */
  AUTH_PASSKEY?: boolean;
  /** Workspace SSO (SAML and OIDC). On unless set to false. */
  AUTH_SSO?: boolean;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Email and password works unless this is "production". */
  NODE_ENV?: string;
}

export interface SignInMethods {
  /** A sign-in code sent by email. */
  emailCode: boolean;
  /** Email and password sign-up and sign-in: development only. */
  emailPassword: boolean;
  github: boolean;
  google: boolean;
  /** Passkeys, for people who added one in account settings. */
  passkey: boolean;
  sso: boolean;
}

/**
 * The sign-in methods a config turns on. Throws when the config can't
 * work, so a mistake stops the server at start rather than showing a
 * button that fails.
 *
 * `canSendEmail` says whether an email provider is set up. Development
 * servers don't need one: they print the codes in their log.
 */
export function signInMethods(
  env: SignInConfig,
  canSendEmail = false
): SignInMethods {
  const development = env.NODE_ENV !== "production";
  const methods: SignInMethods = {
    emailCode: (env.AUTH_EMAIL ?? true) && (development || canSendEmail),
    emailPassword: development,
    github: env.AUTH_GITHUB ?? false,
    google: env.AUTH_GOOGLE ?? false,
    passkey: env.AUTH_PASSKEY ?? true,
    sso: env.AUTH_SSO ?? true,
  };
  if (methods.google && !(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)) {
    throw new Error(
      "AUTH_GOOGLE is on, but GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET is empty"
    );
  }
  if (methods.github && !(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET)) {
    throw new Error(
      "AUTH_GITHUB is on, but GITHUB_CLIENT_ID or GITHUB_CLIENT_SECRET is empty"
    );
  }
  // SSO is set up inside a workspace, so it can't sign up the first person
  // on a new server. In production, email codes, Google or GitHub must.
  if (
    !(
      methods.emailCode ||
      methods.emailPassword ||
      methods.google ||
      methods.github
    )
  ) {
    throw new Error(
      "Nobody could sign up: turn on AUTH_GOOGLE or AUTH_GITHUB, or set up email so AUTH_EMAIL can send codes (SSO alone can't sign up the first person)"
    );
  }
  return methods;
}

/**
 * Better Auth's social providers for the methods that are on. Takes the
 * methods signInMethods worked out, which knows whether email can be sent.
 */
export function socialProviders(env: SignInConfig, methods: SignInMethods) {
  return {
    ...(methods.google && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? {
          google: {
            clientId: env.GOOGLE_CLIENT_ID,
            clientSecret: env.GOOGLE_CLIENT_SECRET,
          },
        }
      : {}),
    ...(methods.github && env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
      ? {
          github: {
            clientId: env.GITHUB_CLIENT_ID,
            clientSecret: env.GITHUB_CLIENT_SECRET,
          },
        }
      : {}),
  };
}

const isSsoPath = (path: string) =>
  path === "/sign-in/sso" || path.startsWith("/sso/");

/**
 * Refuses SSO's routes when SSO is off: signing in through a workspace's
 * identity provider and managing its connections. Email and password, and
 * each social provider, are already off in Better Auth itself when their
 * method is.
 */
export function methodGuard(methods: SignInMethods): BetterAuthPlugin {
  const refuse = createAuthMiddleware(() => {
    throw new APIError("NOT_FOUND", {
      message: "SSO is turned off on this server",
    });
  });
  return {
    id: "track0-sign-in-methods",
    hooks: {
      before: methods.sso
        ? []
        : [{ matcher: (ctx) => isSsoPath(ctx.path ?? ""), handler: refuse }],
    },
  };
}

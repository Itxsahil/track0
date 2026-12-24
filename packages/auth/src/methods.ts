import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";

/**
 * Which ways of signing in a server offers. Each is switched on or off in
 * the server's environment, so a self-hosted instance can, for example,
 * turn email and password off before it goes on the public internet.
 */
export interface SignInConfig {
  /** Email and password. On unless set to false. */
  AUTH_EMAIL_PASSWORD?: boolean;
  /** GitHub. Off unless set to true; needs the two GitHub keys. */
  AUTH_GITHUB?: boolean;
  /** Google. Off unless set to true; needs the two Google keys. */
  AUTH_GOOGLE?: boolean;
  /** Workspace SSO (SAML and OIDC). On unless set to false. */
  AUTH_SSO?: boolean;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

export interface SignInMethods {
  emailPassword: boolean;
  github: boolean;
  google: boolean;
  sso: boolean;
}

/**
 * The sign-in methods a config turns on. Throws when the config can't
 * work, so a mistake stops the server at start rather than showing a
 * button that fails.
 */
export function signInMethods(env: SignInConfig): SignInMethods {
  const methods: SignInMethods = {
    emailPassword: env.AUTH_EMAIL_PASSWORD ?? true,
    github: env.AUTH_GITHUB ?? false,
    google: env.AUTH_GOOGLE ?? false,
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
  // SSO is set up inside a workspace, so it can't sign in the first person
  // on a new server: one of the others has to be on.
  if (!(methods.emailPassword || methods.google || methods.github)) {
    throw new Error(
      "Turn on at least one of AUTH_EMAIL_PASSWORD, AUTH_GOOGLE and AUTH_GITHUB: SSO alone can't sign in the first person"
    );
  }
  return methods;
}

/** Better Auth's social providers for the methods that are on. */
export function socialProviders(env: SignInConfig) {
  const methods = signInMethods(env);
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

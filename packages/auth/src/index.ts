import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import type { Database } from "@track0/db";
import * as schema from "@track0/db/schema/auth";
import { betterAuth } from "better-auth";
import { organization } from "better-auth/plugins/organization";

export interface AuthConfig {
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  CORS_ORIGIN: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

const INVITATION_TTL_SECONDS = 60 * 60 * 24 * 7;

// Google sign-in is optional, so a self-hosted instance works without it.
function googleProvider(env: AuthConfig) {
  if (!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)) {
    return {};
  }
  return {
    google: {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
    },
  };
}

export function createAuth(
  env: AuthConfig,
  database: Database,
  desktopOrigins: readonly string[] = []
) {
  return betterAuth({
    database: drizzleAdapter(database, {
      provider: "pg",
      schema,
    }),
    trustedOrigins: [env.CORS_ORIGIN, ...desktopOrigins],
    emailAndPassword: { enabled: true },
    socialProviders: googleProvider(env),
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    advanced: {
      defaultCookieAttributes: {
        sameSite: "none",
        secure: true,
        httpOnly: true,
      },
    },
    plugins: [
      // A Better Auth "organization" is a track0 workspace: it owns members,
      // roles (owner, admin, member) and invitations.
      organization({
        invitationExpiresIn: INVITATION_TTL_SECONDS,
        cancelPendingInvitationsOnReInvite: true,
        // TODO: send this by email once track0 has an email provider.
        sendInvitationEmail: ({ email, id, organization: workspace }) => {
          const link = new URL(`/invite/${id}`, env.CORS_ORIGIN);
          console.info(
            `[invite] ${email} → ${workspace.name}: ${link.toString()}`
          );
          return Promise.resolve();
        },
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
export type Session = Auth["$Infer"]["Session"];

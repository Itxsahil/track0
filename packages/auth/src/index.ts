import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import type { Database } from "@track0/db";
import * as schema from "@track0/db/schema/auth";
import type { Mailer } from "@track0/email";
import { invitationEmail } from "@track0/email";
import { betterAuth } from "better-auth";
import { organization } from "better-auth/plugins/organization";

import { auditHooks, CLIENT_IP_HEADER } from "./audit";
import { ac, roles } from "./roles";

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
  mailer: Mailer,
  desktopOrigins: readonly string[] = []
) {
  return betterAuth({
    // Member, invitation and workspace changes go to the audit log.
    hooks: auditHooks(database),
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
      // The server puts the client's address here (see CLIENT_IP_HEADER).
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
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
        ac,
        roles,
        invitationExpiresIn: INVITATION_TTL_SECONDS,
        cancelPendingInvitationsOnReInvite: true,
        sendInvitationEmail: async ({
          email,
          id,
          organization: workspace,
          inviter,
        }) => {
          const link = new URL(`/invite/${id}`, env.CORS_ORIGIN).toString();
          if (!mailer.enabled) {
            // Without SMTP the link goes to the server log, so a fresh
            // self-hosted instance can still invite people.
            console.info(`[invite] ${email} → ${workspace.name}: ${link}`);
            return;
          }
          await mailer.send(
            invitationEmail({
              to: email,
              link,
              workspaceName: workspace.name,
              inviterName: inviter.user.name || inviter.user.email,
            })
          );
        },
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
export type Session = Auth["$Infer"]["Session"];

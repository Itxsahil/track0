import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { passkey } from "@better-auth/passkey";
import { sso } from "@better-auth/sso";
import type { Database } from "@track0/db";
import * as schema from "@track0/db/schema/auth";
import type { Mailer } from "@track0/email";
import { invitationEmail } from "@track0/email";
import { betterAuth } from "better-auth";
import { organization } from "better-auth/plugins/organization";

import type { OnMembersChange } from "./audit";
import { auditHooks, CLIENT_IP_HEADER } from "./audit";
import { emailCode, emailCodeGuard, nameFromEmail } from "./email-code";
import { dropUnprovenAccess } from "./linking";
import type { SignInConfig } from "./methods";
import { methodGuard, signInMethods, socialProviders } from "./methods";
import { ac, roles } from "./roles";
import { signInMethodOf, workspaceSignInGuard } from "./sign-in-method";
import {
  SSO_TOKEN_PREFIX,
  ssoGetRole,
  ssoPolicy,
  ssoResolveUser,
  trustSsoEmail,
} from "./sso";
import { refuseThrowawaySignUp } from "./throwaway-email";

export type { SignInMethods } from "./methods";
export { signInMethods } from "./methods";

export interface AuthConfig extends SignInConfig {
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  CORS_ORIGIN: string;
}

const INVITATION_TTL_SECONDS = 60 * 60 * 24 * 7;

export function createAuth(
  env: AuthConfig,
  database: Database,
  mailer: Mailer,
  desktopOrigins: readonly string[] = [],
  onMembersChange?: OnMembersChange
) {
  const methods = signInMethods(env, mailer.enabled);
  return betterAuth({
    // Member, invitation and workspace changes go to the audit log.
    hooks: auditHooks(database, onMembersChange),
    databaseHooks: {
      // An email code says nothing about who someone is, so they have a name
      // to show even if they leave before telling us theirs.
      user: {
        create: {
          // However someone signs up, a throwaway address is refused unless
          // a workspace invited it.
          before: async (created, ctx) => {
            if (ctx) {
              await refuseThrowawaySignUp(ctx.context.adapter, created.email);
            }
            return {
              data: { name: created.name || nameFromEmail(created.email) },
            };
          },
        },
      },
      // Each session records how it signed in, so a workspace can allow
      // only some ways in (Settings → Security).
      session: {
        create: {
          before: (created, ctx) =>
            Promise.resolve({
              data: {
                ...created,
                signInMethod: signInMethodOf(ctx?.path, ctx?.params),
              },
            }),
        },
      },
      // SSO only signs in emails on a domain the workspace proved it owns
      // (see ssoResolveUser), so the identity provider vouches for them.
      // Google and GitHub vouch for theirs, which ends any access from
      // before the email was proven (see dropUnprovenAccess).
      account: {
        create: { before: dropUnprovenAccess(), after: trustSsoEmail() },
      },
    },
    database: drizzleAdapter(database, {
      provider: "pg",
      schema,
      // Postgres transactions for multi-step auth writes. The SSO plugin
      // needs them to check who is signing in before anything is saved.
      transaction: true,
    }),
    trustedOrigins: [env.CORS_ORIGIN, ...desktopOrigins],
    // Development only (see signInMethods).
    emailAndPassword: { enabled: methods.emailPassword },
    socialProviders: socialProviders(env, methods),
    account: {
      // One person is one user. Signing in with Google, GitHub or SSO under
      // an email that already has a user signs in to that user, adding the
      // new way in. The provider must have verified the email. The user
      // needn't have: a password sign-up never proved its address, so
      // whoever does gets the account and the password stops working (see
      // dropUnprovenAccess). It's only safe together with that hook.
      accountLinking: { enabled: true, requireLocalEmailVerified: false },
    },
    session: {
      // Read by the API, sync and Better Auth's workspace routes; never
      // set by the browser (see the session hook above).
      additionalFields: {
        signInMethod: { type: "string", required: false, input: false },
      },
    },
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
            // Without an email provider the link goes to the server log, so a fresh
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
      // Refuses SSO's routes when this server has switched SSO off. First,
      // so it runs before the SSO plugins' own checks.
      methodGuard(methods),
      // Members, invitations and roles follow the workspace's allowed
      // sign-in methods, as the API does.
      workspaceSignInGuard(database),
      // Signing in with a code sent by email, and only that.
      emailCodeGuard(methods),
      emailCode(mailer, {
        development: env.NODE_ENV !== "production",
        webOrigin: env.CORS_ORIGIN,
      }),
      // Passkeys, as in Linear: added in account settings once signed in,
      // then a way in on their own. They're tied to the web app's domain,
      // where the browser creates and uses them.
      ...(methods.passkey
        ? [
            passkey({
              rpID: new URL(env.CORS_ORIGIN).hostname,
              rpName: "track0",
              origin: env.CORS_ORIGIN,
            }),
          ]
        : []),
      // Single sign-on (SAML and OIDC), free for every workspace. Owners
      // and admins connect their identity provider in Settings → SSO and
      // prove they own the email domain with a DNS record.
      sso({
        domainVerification: { enabled: true, tokenPrefix: SSO_TOKEN_PREFIX },
        // People who sign in through a workspace's connection join that
        // workspace as members (unless an invitation is waiting for them).
        organizationProvisioning: { getRole: ssoGetRole },
        // Only emails inside the connection's verified domains sign in.
        resolveUser: ssoResolveUser,
        saml: {
          // Okta, Entra ID, Google and the like always send these.
          requireTimestamps: true,
        },
      }),
      // Must come after sso(): workspace-only connections, one workspace
      // per domain, sign-in by email, and the audit log.
      ssoPolicy(database, onMembersChange),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
export type Session = Auth["$Infer"]["Session"];

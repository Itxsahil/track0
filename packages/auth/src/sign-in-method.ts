import type { Database } from "@track0/db";
import { invitation, organization } from "@track0/db/schema/auth";
import { workspaceSecurity } from "@track0/db/schema/tracker";
import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { eq } from "drizzle-orm";

/**
 * The ways a workspace can allow, as in Linear's Security settings.
 * Email and password isn't one: it's for development only.
 */
export const WORKSPACE_SIGN_IN_METHODS = [
  "email-code",
  "google",
  "github",
  "passkey",
  "sso",
] as const;
export type WorkspaceSignInMethod = (typeof WORKSPACE_SIGN_IN_METHODS)[number];

/** How a session signed in, recorded on it when it's made. */
export type SignInMethod = WorkspaceSignInMethod | "password";

export const SIGN_IN_METHOD_NOT_ALLOWED = "SIGN_IN_METHOD_NOT_ALLOWED";

/**
 * How the sign-in that's making a session happened, from Better Auth's
 * route: a code, Google or GitHub's callback, a passkey, SSO's callback or
 * (development only) a password. Null for anything else.
 */
export function signInMethodOf(
  path: string | undefined,
  params?: Record<string, string | undefined>
): SignInMethod | null {
  if (!path) {
    return null;
  }
  if (path === "/sign-in/email-otp") {
    return "email-code";
  }
  if (path === "/passkey/verify-authentication") {
    return "passkey";
  }
  if (path === "/sign-in/email" || path === "/sign-up/email") {
    return "password";
  }
  if (path.startsWith("/sso/")) {
    return "sso";
  }
  if (path.startsWith("/callback/")) {
    const provider = params?.id ?? path.split("/")[2];
    if (provider === "google" || provider === "github") {
      return provider;
    }
  }
  return null;
}

/**
 * Whether a session that signed in this way may use a workspace that
 * allows these methods (null: every method). A session from before
 * methods were recorded has none, so it signs in again where it's asked.
 */
export function isSignInMethodAllowed(
  allowed: readonly string[] | null | undefined,
  method: string | null | undefined
): boolean {
  if (!allowed) {
    return true;
  }
  return typeof method === "string" && allowed.includes(method);
}

type Reader = Pick<Database, "select">;

/** The methods a workspace allows, or null for all of them. */
export async function allowedSignInMethods(
  db: Reader,
  workspaceId: string
): Promise<string[] | null> {
  const [row] = await db
    .select({ allowed: workspaceSecurity.allowedMethods })
    .from(workspaceSecurity)
    .where(eq(workspaceSecurity.workspaceId, workspaceId))
    .limit(1);
  return row?.allowed ?? null;
}

/**
 * Better Auth's workspace routes that don't need the workspace's rules:
 * listing and making workspaces, answering an invitation, and leaving.
 */
const EXEMPT = new Set([
  "/organization/create",
  "/organization/list",
  "/organization/check-slug",
  "/organization/accept-invitation",
  "/organization/reject-invitation",
  "/organization/get-invitation",
  "/organization/list-user-invitations",
  "/organization/leave",
]);

const stringOf = (value: unknown) =>
  typeof value === "string" && value ? value : undefined;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * Holds Better Auth's workspace routes (members, invitations, roles,
 * settings) to the workspace's allowed sign-in methods, as the API does
 * for everything else. Finds the workspace from the request or, failing
 * that, the session's active one.
 */
export function workspaceSignInGuard(db: Database): BetterAuthPlugin {
  const workspaceOf = async (
    body: Record<string, unknown>,
    query: Record<string, unknown>,
    activeId: string | null | undefined
  ) => {
    const id = stringOf(body.organizationId) ?? stringOf(query.organizationId);
    if (id) {
      return id;
    }
    const slug =
      stringOf(body.organizationSlug) ?? stringOf(query.organizationSlug);
    if (slug) {
      const [row] = await db
        .select({ id: organization.id })
        .from(organization)
        .where(eq(organization.slug, slug))
        .limit(1);
      return row?.id;
    }
    const invitationId =
      stringOf(body.invitationId) ?? stringOf(query.invitationId);
    if (invitationId) {
      const [row] = await db
        .select({ id: invitation.organizationId })
        .from(invitation)
        .where(eq(invitation.id, invitationId))
        .limit(1);
      return row?.id;
    }
    return activeId ?? undefined;
  };

  const check = createAuthMiddleware(async (ctx) => {
    const session = await getSessionFromCtx(ctx);
    if (!session) {
      return;
    }
    const workspaceId = await workspaceOf(
      isRecord(ctx.body) ? ctx.body : {},
      isRecord(ctx.query) ? ctx.query : {},
      session.session.activeOrganizationId
    );
    if (!workspaceId) {
      return;
    }
    const allowed = await allowedSignInMethods(db, workspaceId);
    const method = Reflect.get(session.session, "signInMethod");
    if (
      !isSignInMethodAllowed(
        allowed,
        typeof method === "string" ? method : null
      )
    ) {
      throw new APIError("FORBIDDEN", {
        code: SIGN_IN_METHOD_NOT_ALLOWED,
        message: "This workspace asks you to sign in another way",
      });
    }
  });

  return {
    id: "track0-workspace-sign-in",
    hooks: {
      before: [
        {
          matcher: ({ path = "" }) =>
            path.startsWith("/organization/") && !EXEMPT.has(path),
          handler: check,
        },
      ],
    },
  };
}

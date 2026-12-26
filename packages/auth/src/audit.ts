import type { Database } from "@track0/db";
import { recordAudit } from "@track0/db/audit";
import { member, user } from "@track0/db/schema/auth";
import { createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { eq } from "drizzle-orm";

/**
 * The header the server sets to the client's address on every request it
 * passes to Better Auth, replacing any the client sent. Better Auth reads
 * it too (advanced.ipAddress), for its own rate limits.
 */
export const CLIENT_IP_HEADER = "x-track0-client-ip";

type AuthContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

const text = (value: unknown) => (typeof value === "string" ? value : null);
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object"
    ? Object.fromEntries(Object.entries(value))
    : {};

async function userName(db: Database, userId: string | null) {
  if (!userId) {
    return null;
  }
  const [row] = await db
    .select({ name: user.name, email: user.email })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return row ? `${row.name} (${row.email})` : null;
}

/** A change to who is in a workspace, their roles, or its invitations. */
export interface MembersChange {
  action: "created" | "updated" | "deleted";
  /** Who made the change. */
  actorId: string;
  /** The person who joined, changed or left; the workspace for invitations. */
  id: string;
  workspaceId: string;
}

/** Called after each change, so the server can tell open tabs. */
export type OnMembersChange = (change: MembersChange) => void;

/** The audit actions that change what the members page shows. */
const MEMBER_CHANGES: Record<string, MembersChange["action"]> = {
  "member.invited": "updated",
  "member.invitation_canceled": "updated",
  "member.joined": "created",
  "member.role_changed": "updated",
  "member.removed": "deleted",
  "member.left": "deleted",
};

/** Roles before a change, so the entry can say "from member to admin". */
const previousRoles = new Map<string, string>();

interface Described {
  action: string;
  data?: Record<string, unknown>;
  target: { id: string | null; name: string | null; type: string };
  workspaceId: string;
}

type Describe = (input: {
  actor: { id: string; name: string };
  body: Record<string, unknown>;
  db: Database;
  result: Record<string, unknown>;
}) => Promise<Described | null> | Described | null;

/** An invitation's entry, for inviting and canceling. */
const invitation =
  (action: string, withRole: boolean): Describe =>
  ({ result }) => {
    const workspaceId = text(result.organizationId);
    return workspaceId
      ? {
          workspaceId,
          action,
          target: {
            type: "invitation",
            id: text(result.id),
            name: text(result.email),
          },
          data: withRole ? { role: text(result.role) } : {},
        }
      : null;
  };

/** What each organization endpoint records, by path. */
const DESCRIBE: Record<string, Describe> = {
  "/organization/invite-member": invitation("member.invited", true),
  "/organization/cancel-invitation": invitation(
    "member.invitation_canceled",
    false
  ),
  "/organization/accept-invitation": async ({ db, result }) => {
    const joined = record(result.member);
    const workspaceId = text(joined.organizationId);
    return workspaceId
      ? {
          workspaceId,
          action: "member.joined",
          target: {
            type: "member",
            id: text(joined.userId),
            name: await userName(db, text(joined.userId)),
          },
          data: { role: text(joined.role) },
        }
      : null;
  },
  "/organization/update-member-role": async ({ db, result, body }) => {
    const workspaceId = text(result.organizationId);
    const memberId = text(result.id) ?? text(body.memberId);
    const from = memberId ? previousRoles.get(memberId) : undefined;
    if (memberId) {
      previousRoles.delete(memberId);
    }
    return workspaceId
      ? {
          workspaceId,
          action: "member.role_changed",
          target: {
            type: "member",
            id: text(result.userId),
            name: await userName(db, text(result.userId)),
          },
          data: { from: from ?? null, to: text(result.role) },
        }
      : null;
  },
  "/organization/remove-member": async ({ db, result }) => {
    const removed = record(result.member);
    const workspaceId = text(removed.organizationId);
    return workspaceId
      ? {
          workspaceId,
          action: "member.removed",
          target: {
            type: "member",
            id: text(removed.userId),
            name: await userName(db, text(removed.userId)),
          },
          data: { role: text(removed.role) },
        }
      : null;
  },
  "/organization/leave": ({ result, body, actor }) => {
    const workspaceId =
      text(result.organizationId) ?? text(body.organizationId);
    return workspaceId
      ? {
          workspaceId,
          action: "member.left",
          target: { type: "member", id: actor.id, name: actor.name },
        }
      : null;
  },
  "/organization/create": ({ result }) => {
    const workspaceId = text(result.id);
    return workspaceId
      ? {
          workspaceId,
          action: "workspace.created",
          target: {
            type: "workspace",
            id: workspaceId,
            name: text(result.name),
          },
        }
      : null;
  },
  "/organization/update": ({ result, body }) => {
    const workspaceId = text(result.id);
    const changes = record(body.data);
    return workspaceId
      ? {
          workspaceId,
          action: "workspace.updated",
          target: {
            type: "workspace",
            id: workspaceId,
            name: text(result.name),
          },
          data: Object.fromEntries(
            ["name", "slug", "logo"]
              .filter((key) => key in changes)
              .map((key) => [key, changes[key]])
          ),
        }
      : null;
  },
};

/**
 * Records member, invitation and workspace changes made through Better
 * Auth's organization endpoints. Runs before and after each request; only
 * successful changes are recorded, and passed to onMembersChange if they
 * touch the members.
 */
export function auditHooks(db: Database, onMembersChange?: OnMembersChange) {
  const before = createAuthMiddleware(async (ctx: AuthContext) => {
    if (ctx.path !== "/organization/update-member-role") {
      return;
    }
    const memberId = text(record(ctx.body).memberId);
    if (!memberId) {
      return;
    }
    const [row] = await db
      .select({ role: member.role })
      .from(member)
      .where(eq(member.id, memberId))
      .limit(1);
    if (row) {
      previousRoles.set(memberId, row.role);
    }
  });

  const after = createAuthMiddleware(async (ctx: AuthContext) => {
    const describe = DESCRIBE[ctx.path];
    const { returned } = ctx.context;
    if (
      !describe ||
      returned instanceof Error ||
      returned instanceof Response
    ) {
      return;
    }
    // Organization endpoints load the session in their own middleware, so
    // a global hook has to look it up itself.
    const session =
      ctx.context.session ??
      ctx.context.newSession ??
      (await getSessionFromCtx(ctx));
    if (!session) {
      return;
    }
    const entry = await describe({
      db,
      result: record(returned),
      body: record(ctx.body),
      actor: session.user,
    });
    if (!entry) {
      return;
    }
    const action = MEMBER_CHANGES[entry.action];
    if (action) {
      const { target, workspaceId } = entry;
      onMembersChange?.({
        workspaceId,
        action,
        // An invitation's id opens its invite link, so it isn't passed on.
        id: target.type === "member" && target.id ? target.id : workspaceId,
        actorId: session.user.id,
      });
    }
    const headers = ctx.request?.headers ?? ctx.headers;
    await recordAudit(db, {
      ...entry,
      actor: { id: session.user.id, name: session.user.name },
      request: {
        ip: headers?.get(CLIENT_IP_HEADER) ?? null,
        userAgent: headers?.get("user-agent") ?? null,
      },
    });
  });

  return { before, after };
}

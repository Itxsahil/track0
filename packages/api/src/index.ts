import { ORPCError, os } from "@orpc/server";
import type { Session } from "@track0/auth";
import { loadTeamAccess } from "./access";
import type { Context } from "./context";
import { getMemberRole } from "./services/workspaces";

export const o = os.$context<Context>();

export const publicProcedure = o;

const requireAuth = o.middleware(({ context, next }) => {
  if (!context.session?.user) {
    throw new ORPCError("UNAUTHORIZED");
  }
  return next({
    context: {
      session: context.session,
    },
  });
});

export const protectedProcedure = publicProcedure.use(requireAuth);

/**
 * Lets the call through only if the signed-in user belongs to the
 * workspace named in the input. Use it after .input() on any procedure
 * whose input has a workspaceId.
 */
export const requireWorkspaceMember = os
  .$context<Context & { session: Session }>()
  .middleware(async ({ context, next }, input: { workspaceId: string }) => {
    // An API key reaches only its own workspace, even when its owner
    // belongs to others.
    if (context.apiKey && context.apiKey.workspaceId !== input.workspaceId) {
      throw new ORPCError("NOT_FOUND", { message: "Workspace not found" });
    }
    const role = await getMemberRole(
      context.db,
      input.workspaceId,
      context.session.user.id
    );
    if (!role) {
      // NOT_FOUND rather than FORBIDDEN, so the API doesn't reveal which
      // workspace ids exist.
      throw new ORPCError("NOT_FOUND", { message: "Workspace not found" });
    }
    const access = await loadTeamAccess(
      context.db,
      input.workspaceId,
      context.session.user.id,
      role
    );
    return next({ context: { workspaceRole: role, access } });
  });

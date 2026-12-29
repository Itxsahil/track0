import { ORPCError } from "@orpc/server";
import {
  allowedSignInMethods,
  isSignInMethodAllowed,
  WORKSPACE_SIGN_IN_METHODS,
} from "@track0/auth/sign-in-method";
import { z } from "zod";

import { audit } from "../audit";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import {
  getWorkspaceSecurity,
  joinableWorkspaces,
  joinByDomain,
  updateWorkspaceSecurity,
} from "../services/workspace-security";
import type { WorkspaceRole } from "../services/workspaces";
import { getMemberRole, listMembers } from "../services/workspaces";

const workspaceId = z.string().min(1);

function assertCanManageSecurity(role: WorkspaceRole) {
  if (role !== "owner" && role !== "admin") {
    throw new ORPCError("FORBIDDEN", {
      message: "Only workspace owners and admins can change sign-in settings",
    });
  }
}

export const workspacesRouter = {
  members: protectedProcedure
    .input(z.object({ workspaceId }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const members = await listMembers(context.db, input.workspaceId);
      // Guests are outsiders: they see names, not email addresses.
      return context.access.role === "guest"
        ? members.map((member) => ({ ...member, email: "" }))
        : members;
    }),

  /**
   * Whether this sign-in may open the workspace, and if not, which ways in
   * it allows. The web app asks before loading anything else, so it can
   * offer to sign in again instead of failing on every request.
   */
  access: protectedProcedure
    .input(z.object({ workspaceId }))
    .handler(async ({ context, input }) => {
      const role = await getMemberRole(
        context.db,
        input.workspaceId,
        context.session.user.id
      );
      if (!role) {
        throw new ORPCError("NOT_FOUND", { message: "Workspace not found" });
      }
      const allowed = await allowedSignInMethods(context.db, input.workspaceId);
      return {
        allowed: isSignInMethodAllowed(
          allowed,
          context.session.session.signInMethod
        ),
        allowedMethods: allowed,
        signInMethod: context.session.session.signInMethod ?? null,
      };
    }),

  /** Settings → Security: allowed sign-in methods and approved domains. */
  security: protectedProcedure
    .input(z.object({ workspaceId }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageSecurity(context.workspaceRole);
      return await getWorkspaceSecurity(context.db, input.workspaceId);
    }),

  updateSecurity: protectedProcedure
    .input(
      z.object({
        workspaceId,
        allowedMethods: z.array(z.enum(WORKSPACE_SIGN_IN_METHODS)).nullable(),
        approvedDomains: z.array(z.string().min(1).max(253)).max(20),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageSecurity(context.workspaceRole);
      if (context.apiKey) {
        // A key could otherwise lock its owner's sign-ins out.
        throw new ORPCError("FORBIDDEN", {
          message: "Change sign-in settings in the web app",
        });
      }
      const saved = await updateWorkspaceSecurity(context.db, {
        ...input,
        actor: {
          email: context.session.user.email,
          emailVerified: context.session.user.emailVerified,
          signInMethod: context.session.session.signInMethod,
        },
      });
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "workspace.security_changed",
        target: { type: "workspace", id: input.workspaceId, name: "" },
        data: {
          allowedMethods: saved.allowedMethods,
          domainsAdded: saved.added,
          domainsRemoved: saved.removed,
        },
      });
      // Open tabs re-check who may stay connected.
      context.publish(input.workspaceId, {
        entity: "member",
        action: "updated",
        id: context.session.user.id,
        actorId: context.session.user.id,
      });
      return {
        allowedMethods: saved.allowedMethods,
        approvedDomains: saved.approvedDomains,
      };
    }),

  /** Workspaces this person can join through an approved email domain. */
  joinable: protectedProcedure.handler(
    async ({ context }) =>
      await joinableWorkspaces(context.db, context.session.user)
  ),

  join: protectedProcedure
    .input(z.object({ workspaceId }))
    .handler(async ({ context, input }) => {
      const joined = await joinByDomain(context.db, {
        workspaceId: input.workspaceId,
        person: context.session.user,
        signInMethod: context.session.session.signInMethod,
      });
      await audit(context, {
        workspaceId: joined.id,
        action: "member.joined_by_domain",
        target: {
          type: "user",
          id: context.session.user.id,
          name: context.session.user.name,
        },
        data: { email: context.session.user.email },
      });
      context.publish(joined.id, {
        entity: "member",
        action: "created",
        id: context.session.user.id,
        actorId: context.session.user.id,
      });
      return joined;
    }),
};

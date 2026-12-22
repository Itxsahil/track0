import { z } from "zod";
import { assertNotGuest } from "../access";
import type { Context } from "../context";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import {
  assertCanManageAgents,
  createAgent,
  createAgentKey,
  listAgents,
  removeAgent,
  updateAgent,
} from "../services/agents";
import { assertNotApiKey } from "../services/api-keys";

const workspaceId = z.string().min(1);
const agentId = z.string().min(1);
const name = z.string().trim().min(1).max(60);
const description = z.string().trim().max(500);

function publishMembers(context: Context, inWorkspace: string, id: string) {
  context.publish(inWorkspace, {
    entity: "member",
    action: "updated",
    id,
    actorId: context.session?.user.id ?? null,
  });
}

export const agentsRouter = {
  list: protectedProcedure
    .input(z.object({ workspaceId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertNotGuest(context.access);
      return listAgents(context.db, input.workspaceId);
    }),

  create: protectedProcedure
    .input(z.object({ workspaceId, name, description: description.optional() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageAgents(context.workspaceRole);
      const created = await createAgent(context.db, {
        ...input,
        actorId: context.session.user.id,
      });
      publishMembers(context, input.workspaceId, created.id);
      return created;
    }),

  update: protectedProcedure
    .input(
      z.object({
        workspaceId,
        agentId,
        name: name.optional(),
        description: description.nullable().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageAgents(context.workspaceRole);
      const updated = await updateAgent(context.db, input);
      publishMembers(context, input.workspaceId, updated.id);
      return updated;
    }),

  /** Revokes its keys, unassigns its issues and ends its membership. */
  remove: protectedProcedure
    .input(z.object({ workspaceId, agentId }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageAgents(context.workspaceRole);
      const removed = await removeAgent(context.db, {
        ...input,
        actorId: context.session.user.id,
      });
      publishMembers(context, input.workspaceId, removed.id);
      for (const issueId of removed.unassignedIssueIds) {
        context.publish(input.workspaceId, {
          entity: "issue",
          action: "updated",
          id: issueId,
          actorId: context.session.user.id,
        });
      }
      return removed;
    }),

  /** An API key that acts as the agent, returned once in `secret`. */
  createKey: protectedProcedure
    .input(z.object({ workspaceId, agentId, name }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertNotApiKey(context.apiKey);
      assertCanManageAgents(context.workspaceRole);
      return createAgentKey(context.db, input);
    }),
};

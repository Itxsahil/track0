import { z } from "zod";

import { protectedProcedure, requireWorkspaceMember } from "../index";
import {
  createIssue,
  getIssueByIdentifier,
  listIssues,
  updateIssue,
} from "../services/issues";

const workspaceId = z.string().min(1);
const title = z.string().trim().min(1).max(500);
const description = z.string().max(100_000).nullable();
/** 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
const priority = z.int().min(0).max(4);
const userId = z.string().min(1);

export const issuesRouter = {
  list: protectedProcedure
    .input(
      z.object({
        workspaceId,
        teamId: z.uuid().optional(),
        stateId: z.uuid().optional(),
        assigneeId: userId.optional(),
        limit: z.int().min(1).max(1000).optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => listIssues(context.db, input)),

  get: protectedProcedure
    .input(z.object({ workspaceId, identifier: z.string().min(3).max(20) }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      getIssueByIdentifier(context.db, input.workspaceId, input.identifier)
    ),

  create: protectedProcedure
    .input(
      z.object({
        workspaceId,
        teamId: z.uuid(),
        title,
        description: description.optional(),
        priority: priority.optional(),
        stateId: z.uuid().optional(),
        assigneeId: userId.nullable().optional(),
        parentId: z.uuid().nullable().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      createIssue(context.db, { ...input, actorId: context.session.user.id })
    ),

  update: protectedProcedure
    .input(
      z.object({
        workspaceId,
        issueId: z.uuid(),
        title: title.optional(),
        description: description.optional(),
        priority: priority.optional(),
        stateId: z.uuid().optional(),
        assigneeId: userId.nullable().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      updateIssue(context.db, { ...input, actorId: context.session.user.id })
    ),
};

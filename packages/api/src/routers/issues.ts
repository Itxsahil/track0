import { z } from "zod";

import { protectedProcedure, requireWorkspaceMember } from "../index";
import { listIssuePullRequests } from "../services/github";
import {
  createIssue,
  getIssueById,
  getIssueByIdentifier,
  listIssueActivity,
  listIssues,
  moveIssue,
  setIssueArchived,
  setIssueLabels,
  updateIssue,
} from "../services/issues";
import {
  addRelation,
  listRelations,
  removeRelation,
} from "../services/relations";
import { searchIssues } from "../services/search";

const workspaceId = z.string().min(1);
const issueId = z.uuid();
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
        assigneeId: userId.nullable().optional(),
        labelId: z.uuid().optional(),
        priority: priority.optional(),
        cycleId: z.uuid().nullable().optional(),
        projectId: z.uuid().nullable().optional(),
        milestoneId: z.uuid().optional(),
        parentId: z.uuid().optional(),
        includeArchived: z.boolean().optional(),
        limit: z.int().min(1).max(1000).optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => listIssues(context.db, input)),

  /** Full-text and fuzzy search over titles, descriptions and comments. */
  search: protectedProcedure
    .input(
      z.object({
        workspaceId,
        query: z.string().trim().min(1).max(200),
        teamId: z.uuid().optional(),
        includeArchived: z.boolean().optional(),
        limit: z.int().min(1).max(100).optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => searchIssues(context.db, input)),

  get: protectedProcedure
    .input(z.object({ workspaceId, identifier: z.string().min(3).max(20) }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      getIssueByIdentifier(context.db, input.workspaceId, input.identifier)
    ),

  getById: protectedProcedure
    .input(z.object({ workspaceId, issueId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      getIssueById(context.db, input.workspaceId, input.issueId)
    ),

  activity: protectedProcedure
    .input(z.object({ workspaceId, issueId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      listIssueActivity(context.db, input.workspaceId, input.issueId)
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
        cycleId: z.uuid().nullable().optional(),
        projectId: z.uuid().nullable().optional(),
        milestoneId: z.uuid().nullable().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const actorId = context.session.user.id;
      const created = await createIssue(context.db, { ...input, actorId });
      context.publish(input.workspaceId, {
        entity: "issue",
        action: "created",
        id: created.id,
        actorId,
      });
      return created;
    }),

  update: protectedProcedure
    .input(
      z.object({
        workspaceId,
        issueId,
        title: title.optional(),
        description: description.optional(),
        priority: priority.optional(),
        stateId: z.uuid().optional(),
        assigneeId: userId.nullable().optional(),
        parentId: z.uuid().nullable().optional(),
        cycleId: z.uuid().nullable().optional(),
        projectId: z.uuid().nullable().optional(),
        milestoneId: z.uuid().nullable().optional(),
        dueDate: z.iso.date().nullable().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const actorId = context.session.user.id;
      const updated = await updateIssue(context.db, { ...input, actorId });
      context.publish(input.workspaceId, {
        entity: "issue",
        action: "updated",
        id: updated.id,
        actorId,
      });
      return updated;
    }),

  move: protectedProcedure
    .input(
      z.object({
        workspaceId,
        issueId,
        stateId: z.uuid().optional(),
        previousId: z.uuid().nullable().optional(),
        nextId: z.uuid().nullable().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const actorId = context.session.user.id;
      const moved = await moveIssue(context.db, { ...input, actorId });
      context.publish(input.workspaceId, {
        entity: "issue",
        action: "updated",
        id: moved.id,
        actorId,
      });
      return moved;
    }),

  setArchived: protectedProcedure
    .input(z.object({ workspaceId, issueId, archived: z.boolean() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const actorId = context.session.user.id;
      const result = await setIssueArchived(context.db, { ...input, actorId });
      context.publish(input.workspaceId, {
        entity: "issue",
        action: "updated",
        id: result.id,
        actorId,
      });
      return result;
    }),

  setLabels: protectedProcedure
    .input(
      z.object({ workspaceId, issueId, labelIds: z.array(z.uuid()).max(50) })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const actorId = context.session.user.id;
      const result = await setIssueLabels(context.db, { ...input, actorId });
      context.publish(input.workspaceId, {
        entity: "issue",
        action: "updated",
        id: result.id,
        actorId,
      });
      return result;
    }),

  /** Pull requests linked from GitHub. */
  pullRequests: protectedProcedure
    .input(z.object({ workspaceId, issueId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      listIssuePullRequests(context.db, input.workspaceId, input.issueId)
    ),

  relations: protectedProcedure
    .input(z.object({ workspaceId, issueId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      listRelations(context.db, input.workspaceId, input.issueId)
    ),

  addRelation: protectedProcedure
    .input(
      z.object({
        workspaceId,
        issueId,
        relatedIssueId: issueId,
        kind: z.enum(["blocks", "blocked_by", "duplicate_of", "related"]),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const actorId = context.session.user.id;
      const result = await addRelation(context.db, { ...input, actorId });
      for (const id of result.issueIds) {
        context.publish(input.workspaceId, {
          entity: "issue",
          action: "updated",
          id,
          actorId,
        });
      }
      return result.relations;
    }),

  removeRelation: protectedProcedure
    .input(z.object({ workspaceId, relationId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const actorId = context.session.user.id;
      const result = await removeRelation(context.db, { ...input, actorId });
      for (const id of result.issueIds) {
        context.publish(input.workspaceId, {
          entity: "issue",
          action: "updated",
          id,
          actorId,
        });
      }
      return { id: result.id };
    }),
};

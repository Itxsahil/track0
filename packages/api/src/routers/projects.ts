import { z } from "zod";
import type { Context } from "../context";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import {
  createMilestone,
  createProject,
  deleteMilestone,
  deleteProject,
  getProject,
  listProjects,
  updateMilestone,
  updateProject,
} from "../services/projects";

const workspaceId = z.string().min(1);
const projectId = z.uuid();
const milestoneId = z.uuid();
const name = z.string().trim().min(1).max(200);
const description = z.string().max(100_000).nullable();
const day = z.iso.date().nullable();
const status = z.enum([
  "backlog",
  "planned",
  "started",
  "paused",
  "completed",
  "canceled",
]);

function publishProject(
  context: Context,
  inWorkspace: string,
  action: "created" | "updated" | "deleted",
  id: string,
  actorId: string
) {
  context.publish(inWorkspace, { entity: "project", action, id, actorId });
}

function publishIssues(
  context: Context,
  inWorkspace: string,
  issueIds: string[],
  actorId: string
) {
  for (const id of issueIds) {
    context.publish(inWorkspace, {
      entity: "issue",
      action: "updated",
      id,
      actorId,
    });
  }
}

export const projectsRouter = {
  list: protectedProcedure
    .input(
      z.object({
        workspaceId,
        teamId: z.uuid().optional(),
        status: status.optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => listProjects(context.db, input)),

  get: protectedProcedure
    .input(z.object({ workspaceId, projectId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      getProject(context.db, input.workspaceId, input.projectId)
    ),

  create: protectedProcedure
    .input(
      z.object({
        workspaceId,
        name,
        description: description.optional(),
        status: status.optional(),
        leadId: z.string().min(1).nullable().optional(),
        startDate: day.optional(),
        targetDate: day.optional(),
        teamIds: z.array(z.uuid()).min(1).max(50),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const created = await createProject(context.db, input);
      publishProject(
        context,
        input.workspaceId,
        "created",
        created.id,
        context.session.user.id
      );
      return created;
    }),

  update: protectedProcedure
    .input(
      z.object({
        workspaceId,
        projectId,
        name: name.optional(),
        description: description.optional(),
        status: status.optional(),
        leadId: z.string().min(1).nullable().optional(),
        startDate: day.optional(),
        targetDate: day.optional(),
        teamIds: z.array(z.uuid()).min(1).max(50).optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const updated = await updateProject(context.db, input);
      publishProject(
        context,
        input.workspaceId,
        "updated",
        updated.id,
        context.session.user.id
      );
      return updated;
    }),

  delete: protectedProcedure
    .input(z.object({ workspaceId, projectId }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const actorId = context.session.user.id;
      const deleted = await deleteProject(context.db, { ...input, actorId });
      publishProject(
        context,
        input.workspaceId,
        "deleted",
        deleted.id,
        actorId
      );
      publishIssues(context, input.workspaceId, deleted.issueIds, actorId);
      return deleted;
    }),

  createMilestone: protectedProcedure
    .input(
      z.object({
        workspaceId,
        projectId,
        name,
        description: description.optional(),
        targetDate: day.optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const created = await createMilestone(context.db, input);
      publishProject(
        context,
        input.workspaceId,
        "updated",
        created.projectId,
        context.session.user.id
      );
      return created;
    }),

  updateMilestone: protectedProcedure
    .input(
      z.object({
        workspaceId,
        milestoneId,
        name: name.optional(),
        description: description.optional(),
        targetDate: day.optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const updated = await updateMilestone(context.db, input);
      publishProject(
        context,
        input.workspaceId,
        "updated",
        updated.projectId,
        context.session.user.id
      );
      return updated;
    }),

  deleteMilestone: protectedProcedure
    .input(z.object({ workspaceId, milestoneId }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const actorId = context.session.user.id;
      const deleted = await deleteMilestone(context.db, { ...input, actorId });
      publishProject(
        context,
        input.workspaceId,
        "updated",
        deleted.projectId,
        actorId
      );
      publishIssues(context, input.workspaceId, deleted.issueIds, actorId);
      return deleted;
    }),
};

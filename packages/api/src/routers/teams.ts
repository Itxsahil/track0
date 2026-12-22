import { z } from "zod";
import { assertNotGuest, assertTeamVisible, canSeeTeam } from "../access";
import type { Context } from "../context";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import { updateCycleSettings } from "../services/cycles";
import {
  addTeamMember,
  assertCanManageTeams,
  listTeamMembers,
  removeTeamMember,
  setTeamPrivate,
} from "../services/team-members";
import { createTeam, listStates, listTeams } from "../services/teams";
import {
  assertCanEditWorkflow,
  CATEGORY_ORDER,
  createState,
  deleteState,
  listWorkflow,
  reorderStates,
  updateState,
} from "../services/workflow";

const workspaceId = z.string().min(1);
const stateName = z.string().trim().min(1).max(40);
const color = z.string().trim();
const category = z.enum(CATEGORY_ORDER);

/** Open tabs refetch the team's states (and moved issues). */
function publishWorkflow(
  context: Context & { session: { user: { id: string } } },
  inWorkspace: string,
  teamId: string,
  issueIds: string[] = []
) {
  const actorId = context.session.user.id;
  context.publish(inWorkspace, {
    entity: "team",
    action: "updated",
    id: teamId,
    actorId,
  });
  for (const id of issueIds) {
    context.publish(inWorkspace, {
      entity: "issue",
      action: "updated",
      id,
      actorId,
    });
  }
}

export const teamsRouter = {
  list: protectedProcedure
    .input(z.object({ workspaceId }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const teams = await listTeams(context.db, input.workspaceId);
      return teams.filter((row) => canSeeTeam(context.access, row.id));
    }),

  create: protectedProcedure
    .input(
      z.object({
        workspaceId,
        name: z.string().trim().min(1).max(80),
        key: z
          .string()
          .trim()
          .toUpperCase()
          .regex(
            /^[A-Z][A-Z0-9]{1,6}$/u,
            "2 to 7 letters or digits, starting with a letter"
          ),
        private: z.boolean().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertNotGuest(context.access);
      const created = await createTeam(context.db, {
        ...input,
        creatorId: context.session.user.id,
      });
      context.publish(input.workspaceId, {
        entity: "team",
        action: "created",
        id: created.id,
        actorId: context.session.user.id,
      });
      return created;
    }),

  states: protectedProcedure
    .input(z.object({ workspaceId, teamId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertTeamVisible(context.access, input.teamId);
      return listStates(context.db, input.workspaceId, input.teamId);
    }),

  updateCycleSettings: protectedProcedure
    .input(
      z.object({
        workspaceId,
        teamId: z.uuid(),
        cyclesEnabled: z.boolean().optional(),
        cycleDurationWeeks: z.int().min(1).max(8).optional(),
        upcomingCycleCount: z.int().min(0).max(6).optional(),
        firstCycleStartsAt: z.coerce.date().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertNotGuest(context.access);
      assertTeamVisible(context.access, input.teamId);
      const actorId = context.session.user.id;
      const result = await updateCycleSettings(context.db, input);
      context.publish(input.workspaceId, {
        entity: "team",
        action: "updated",
        id: result.team.id,
        actorId,
      });
      for (const id of result.createdCycleIds) {
        context.publish(input.workspaceId, {
          entity: "cycle",
          action: "created",
          id,
          actorId,
        });
      }
      return result.team;
    }),

  /** The team's states in board order, with issue counts. */
  workflow: protectedProcedure
    .input(z.object({ workspaceId, teamId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertTeamVisible(context.access, input.teamId);
      return listWorkflow(context.db, input.workspaceId, input.teamId);
    }),

  createState: protectedProcedure
    .input(
      z.object({
        workspaceId,
        teamId: z.uuid(),
        name: stateName,
        category,
        color,
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanEditWorkflow(context.workspaceRole);
      const created = await createState(context.db, input);
      publishWorkflow(context, input.workspaceId, input.teamId);
      return created;
    }),

  updateState: protectedProcedure
    .input(
      z.object({
        workspaceId,
        stateId: z.uuid(),
        name: stateName.optional(),
        color: color.optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanEditWorkflow(context.workspaceRole);
      const updated = await updateState(context.db, input);
      if (updated) {
        publishWorkflow(context, input.workspaceId, updated.teamId);
      }
      return updated;
    }),

  /** Every state of the team, in the new order. */
  reorderStates: protectedProcedure
    .input(
      z.object({
        workspaceId,
        teamId: z.uuid(),
        stateIds: z.array(z.uuid()).min(1).max(50),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanEditWorkflow(context.workspaceRole);
      const result = await reorderStates(context.db, input);
      publishWorkflow(context, input.workspaceId, input.teamId);
      return result;
    }),

  /** Moves the state's issues to moveToStateId, then deletes it. */
  deleteState: protectedProcedure
    .input(
      z.object({ workspaceId, stateId: z.uuid(), moveToStateId: z.uuid() })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanEditWorkflow(context.workspaceRole);
      const result = await deleteState(context.db, {
        ...input,
        actorId: context.session.user.id,
      });
      publishWorkflow(
        context,
        input.workspaceId,
        result.teamId,
        result.movedIssueIds
      );
      return result;
    }),

  /** Who belongs to the team. */
  members: protectedProcedure
    .input(z.object({ workspaceId, teamId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertTeamVisible(context.access, input.teamId);
      return listTeamMembers(context.db, input);
    }),

  addMember: protectedProcedure
    .input(z.object({ workspaceId, teamId: z.uuid(), userId: z.string() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageTeams(context.workspaceRole);
      const added = await addTeamMember(context.db, input);
      publishWorkflow(context, input.workspaceId, input.teamId);
      return added;
    }),

  removeMember: protectedProcedure
    .input(z.object({ workspaceId, teamId: z.uuid(), userId: z.string() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageTeams(context.workspaceRole);
      const removed = await removeTeamMember(context.db, input);
      publishWorkflow(context, input.workspaceId, input.teamId);
      return removed;
    }),

  /** Private teams are seen only by their members, owners and admins. */
  setPrivate: protectedProcedure
    .input(z.object({ workspaceId, teamId: z.uuid(), private: z.boolean() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageTeams(context.workspaceRole);
      const updated = await setTeamPrivate(context.db, input);
      publishWorkflow(context, input.workspaceId, input.teamId);
      return updated;
    }),
};

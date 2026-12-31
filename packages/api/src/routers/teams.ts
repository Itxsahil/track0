import { z } from "zod";
import { assertNotGuest, assertTeamVisible, canSeeTeam } from "../access";
import { audit, personName, teamName } from "../audit";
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
import { updateTeamProcess } from "../services/triage";
import {
  assertCanEditWorkflow,
  CATEGORY_ORDER,
  createState,
  deleteState,
  listWorkflow,
  reorderStates,
  updateState,
} from "../services/workflow";
import { listMembers } from "../services/workspaces";
import { isTimeZone } from "../time-zone";

const workspaceId = z.string().min(1);
/** An IANA time zone, such as "Asia/Kolkata". */
const timeZone = z
  .string()
  .trim()
  .refine(isTimeZone, "Not a time zone this server knows");
/** Up to a year; null for no deadline. */
const SLA_HOURS = z.number().positive().max(8760).nullable();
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

/**
 * Tells people who may just have lost sight of a team. Its own events only
 * reach those who can still see it, so without this their open tabs would
 * go on showing it.
 */
function publishAccessLost(
  context: Context & { session: { user: { id: string } } },
  inWorkspace: string,
  teamId: string,
  recipientIds: string[]
) {
  context.publish(inWorkspace, {
    entity: "team",
    action: "updated",
    id: teamId,
    actorId: context.session.user.id,
    recipientIds,
  });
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
        timeZone: timeZone.optional(),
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
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "team.created",
        target: {
          type: "team",
          id: created.id,
          name: `${created.name} (${created.key})`,
        },
        data: { private: created.private },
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
        timeZone: timeZone.optional(),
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
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "team.cycles_changed",
        target: {
          type: "team",
          id: result.team.id,
          name: await teamName(context.db, result.team.id),
        },
        data: {
          cyclesEnabled: input.cyclesEnabled,
          cycleDurationWeeks: input.cycleDurationWeeks,
          upcomingCycleCount: input.upcomingCycleCount,
          timeZone: input.timeZone,
        },
      });
      return result.team;
    }),

  /**
   * Triage on or off, and the SLA policy: hours to finish an issue by
   * priority ("1" urgent to "4" low; null for none).
   */
  updateProcess: protectedProcedure
    .input(
      z.object({
        workspaceId,
        teamId: z.uuid(),
        triageEnabled: z.boolean().optional(),
        slaHours: z
          .object({
            "1": SLA_HOURS,
            "2": SLA_HOURS,
            "3": SLA_HOURS,
            "4": SLA_HOURS,
          })
          .partial()
          .optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      // Team process, like the workflow: owners and admins.
      assertCanEditWorkflow(context.workspaceRole);
      assertTeamVisible(context.access, input.teamId);
      const result = await updateTeamProcess(context.db, input);
      if (result.changed.length === 0) {
        return result;
      }
      context.publish(input.workspaceId, {
        entity: "team",
        action: "updated",
        id: input.teamId,
        actorId: context.session.user.id,
      });
      const target = {
        type: "team",
        id: input.teamId,
        name: await teamName(context.db, input.teamId),
      };
      if (result.changed.includes("triageEnabled")) {
        await audit(context, {
          workspaceId: input.workspaceId,
          action: "team.triage_changed",
          target,
          data: { triageEnabled: result.triageEnabled },
        });
      }
      if (result.changed.includes("slaHours")) {
        await audit(context, {
          workspaceId: input.workspaceId,
          action: "team.sla_changed",
          target,
          data: { slaHours: result.slaHours },
        });
      }
      return result;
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
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "workflow.state_created",
        target: { type: "state", id: created?.id, name: input.name },
        data: {
          team: await teamName(context.db, input.teamId),
          category: input.category,
        },
      });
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
        await audit(context, {
          workspaceId: input.workspaceId,
          action: "workflow.state_changed",
          target: { type: "state", id: updated.id, name: updated.name },
          data: {
            team: await teamName(context.db, updated.teamId),
            name: input.name,
            color: input.color,
          },
        });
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
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "workflow.state_deleted",
        target: { type: "state", id: input.stateId, name: result.name },
        data: {
          team: await teamName(context.db, result.teamId),
          movedTo: result.movedTo,
          movedIssues: result.movedIssueIds.length,
        },
      });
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
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "team.member_added",
        target: {
          type: "team",
          id: input.teamId,
          name: await teamName(context.db, input.teamId),
        },
        data: { member: await personName(context.db, input.userId) },
      });
      return added;
    }),

  removeMember: protectedProcedure
    .input(z.object({ workspaceId, teamId: z.uuid(), userId: z.string() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageTeams(context.workspaceRole);
      const removed = await removeTeamMember(context.db, input);
      publishWorkflow(context, input.workspaceId, input.teamId);
      publishAccessLost(context, input.workspaceId, input.teamId, [
        input.userId,
      ]);
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "team.member_removed",
        target: {
          type: "team",
          id: input.teamId,
          name: await teamName(context.db, input.teamId),
        },
        data: { member: await personName(context.db, input.userId) },
      });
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
      if (input.private) {
        const members = await listMembers(context.db, input.workspaceId);
        publishAccessLost(
          context,
          input.workspaceId,
          input.teamId,
          members.map((entry) => entry.id)
        );
      }
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "team.privacy_changed",
        target: {
          type: "team",
          id: input.teamId,
          name: await teamName(context.db, input.teamId),
        },
        data: { private: input.private },
      });
      return updated;
    }),
};

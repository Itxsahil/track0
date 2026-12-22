import { z } from "zod";

import {
  assertIssueVisible,
  assertNotGuest,
  assertTeamVisible,
  visibleTeamIds,
} from "../access";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import {
  acceptTriage,
  declineTriage,
  listTriage,
  snoozeTriage,
  triageCounts,
} from "../services/triage";

const workspaceId = z.string().min(1);

/**
 * The triage queue: issues filed without a state (or by guests and
 * agents) in teams that use triage, waiting for a member to accept,
 * decline or snooze them. Guests can file into it but not work it.
 */
export const triageRouter = {
  list: protectedProcedure
    .input(
      z.object({
        workspaceId,
        teamId: z.uuid(),
        includeSnoozed: z.boolean().default(false),
      })
    )
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertNotGuest(context.access);
      assertTeamVisible(context.access, input.teamId);
      return listTriage(context.db, input);
    }),

  /** Waiting issues per team id, for badges. */
  counts: protectedProcedure
    .input(z.object({ workspaceId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      if (context.access.role === "guest") {
        const none: Record<string, number> = {};
        return none;
      }
      return triageCounts(context.db, {
        workspaceId: input.workspaceId,
        teamIds: visibleTeamIds(context.access),
      });
    }),

  accept: protectedProcedure
    .input(
      z.object({
        workspaceId,
        issueId: z.uuid(),
        stateId: z.uuid().optional(),
        priority: z.int().min(0).max(4).optional(),
        assigneeId: z.string().min(1).nullable().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertNotGuest(context.access);
      await assertIssueVisible(
        context.db,
        context.access,
        input.workspaceId,
        input.issueId
      );
      const actorId = context.session.user.id;
      const result = await acceptTriage(context.db, { ...input, actorId });
      context.publish(input.workspaceId, {
        entity: "issue",
        action: "updated",
        id: result.id,
        actorId,
      });
      return result;
    }),

  decline: protectedProcedure
    .input(
      z.object({
        workspaceId,
        issueId: z.uuid(),
        reason: z.string().max(2000).optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertNotGuest(context.access);
      await assertIssueVisible(
        context.db,
        context.access,
        input.workspaceId,
        input.issueId
      );
      const actorId = context.session.user.id;
      const result = await declineTriage(context.db, { ...input, actorId });
      context.publish(input.workspaceId, {
        entity: "issue",
        action: "updated",
        id: result.id,
        actorId,
      });
      return result;
    }),

  /** Hides an issue from the queue until a time; null brings it back. */
  snooze: protectedProcedure
    .input(
      z.object({
        workspaceId,
        issueId: z.uuid(),
        until: z.coerce.date().nullable(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertNotGuest(context.access);
      await assertIssueVisible(
        context.db,
        context.access,
        input.workspaceId,
        input.issueId
      );
      const actorId = context.session.user.id;
      const result = await snoozeTriage(context.db, { ...input, actorId });
      context.publish(input.workspaceId, {
        entity: "issue",
        action: "updated",
        id: result.id,
        actorId,
      });
      return result;
    }),
};

import { stateCategory } from "@track0/db/schema/tracker";
import { z } from "zod";

import { audit } from "../audit";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import {
  assertCanManageAutomations,
  createAutomation,
  deleteAutomation,
  listAutomationRuns,
  listAutomations,
  updateAutomation,
} from "../services/automations";

const workspaceId = z.string().min(1);
const category = z.enum(stateCategory.enumValues);

const trigger = z.enum([
  "issue_created",
  "status_changed",
  "priority_changed",
  "label_added",
  "assignee_changed",
  "commented",
  "stale",
]);

const triggerConfig = z.object({
  category: category.optional(),
  priority: z.int().min(0).max(4).optional(),
  labelId: z.uuid().optional(),
  assignee: z.enum(["none", "anyone"]).optional(),
  days: z.int().min(1).max(365).optional(),
});

const action = z.union([
  z.object({ type: z.literal("set_status"), category }),
  z.object({ type: z.literal("set_status"), stateId: z.uuid() }),
  z.object({
    type: z.literal("set_priority"),
    priority: z.int().min(0).max(4),
  }),
  z.object({ type: z.literal("assign"), userId: z.string().min(1).nullable() }),
  z.object({ type: z.literal("assign_creator") }),
  z.object({ type: z.literal("add_label"), labelId: z.uuid() }),
  z.object({ type: z.literal("remove_label"), labelId: z.uuid() }),
  z.object({
    type: z.literal("comment"),
    body: z.string().trim().min(1).max(5000),
  }),
  z.object({ type: z.literal("archive") }),
]);

const fields = {
  name: z.string().trim().min(1).max(100),
  teamId: z.uuid().nullable().optional(),
  enabled: z.boolean().optional(),
  trigger,
  triggerConfig: triggerConfig.default({}),
  condition: z.string().max(500).nullable().optional(),
  actions: z.array(action).min(1).max(5),
};

/** An update that only turns the automation on or off. */
const onlyToggles = (input: Record<string, unknown>) =>
  input.enabled !== undefined &&
  ["name", "teamId", "trigger", "triggerConfig", "condition", "actions"].every(
    (key) => input[key] === undefined
  );

const target = (row: { id: string; name: string }) => ({
  type: "automation",
  id: row.id,
  name: row.name,
});

/**
 * Rules that act on issues by themselves: a trigger, an optional TQL
 * condition and up to five actions. Owners and admins manage them.
 */
export const automationsRouter = {
  list: protectedProcedure
    .input(z.object({ workspaceId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertCanManageAutomations(context.workspaceRole);
      return listAutomations(context.db, input.workspaceId);
    }),

  /** The latest runs of one automation, newest first. */
  runs: protectedProcedure
    .input(z.object({ workspaceId, automationId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertCanManageAutomations(context.workspaceRole);
      return listAutomationRuns(
        context.db,
        input.workspaceId,
        input.automationId
      );
    }),

  create: protectedProcedure
    .input(z.object({ workspaceId, ...fields }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageAutomations(context.workspaceRole);
      const created = await createAutomation(context.db, {
        ...input,
        actorId: context.session.user.id,
      });
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "automation.created",
        target: target(created),
        data: { trigger: created.trigger },
      });
      return created;
    }),

  update: protectedProcedure
    .input(
      z.object({
        workspaceId,
        id: z.uuid(),
        name: fields.name.optional(),
        teamId: fields.teamId,
        enabled: fields.enabled,
        trigger: trigger.optional(),
        triggerConfig: triggerConfig.optional(),
        condition: fields.condition,
        actions: fields.actions.optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageAutomations(context.workspaceRole);
      const updated = await updateAutomation(context.db, input);
      await audit(context, {
        workspaceId: input.workspaceId,
        action: onlyToggles(input)
          ? "automation.toggled"
          : "automation.updated",
        target: target(updated),
        data: { enabled: updated.enabled },
      });
      return updated;
    }),

  delete: protectedProcedure
    .input(z.object({ workspaceId, id: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageAutomations(context.workspaceRole);
      const removed = await deleteAutomation(
        context.db,
        input.workspaceId,
        input.id
      );
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "automation.deleted",
        target: target(removed),
        data: {},
      });
      return { id: removed.id };
    }),
};

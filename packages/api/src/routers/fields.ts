import { z } from "zod";
import { assertIssueVisible, assertTeamVisible, canSeeTeam } from "../access";
import { audit } from "../audit";
import type { Context } from "../context";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import {
  assertCanManageFields,
  createField,
  deleteField,
  FIELD_TYPES,
  listFields,
  listIssueFieldValues,
  setIssueFieldValue,
  updateField,
} from "../services/custom-fields";

const workspaceId = z.string().min(1);
const fieldId = z.uuid();
const name = z.string().trim().min(1).max(40);
const options = z
  .array(
    z.object({
      id: z.string().optional(),
      name: z.string().trim().min(1).max(40),
      color: z.string().trim(),
    })
  )
  .max(50);
const value = z
  .union([z.string().max(2000), z.number(), z.boolean()])
  .nullable();

/** Open tabs refetch fields (and issues, whose values show them). */
function publishFields(
  context: Context & { session: { user: { id: string } } },
  inWorkspace: string,
  id: string
) {
  context.publish(inWorkspace, {
    entity: "field",
    action: "updated",
    id,
    actorId: context.session.user.id,
  });
}

export const fieldsRouter = {
  /** With a team, only the fields that apply to its issues. */
  list: protectedProcedure
    .input(z.object({ workspaceId, teamId: z.uuid().optional() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      if (input.teamId) {
        assertTeamVisible(context.access, input.teamId);
      }
      const fields = await listFields(context.db, input);
      return fields.filter(
        (field) => !field.teamId || canSeeTeam(context.access, field.teamId)
      );
    }),

  create: protectedProcedure
    .input(
      z.object({
        workspaceId,
        name,
        type: z.enum(FIELD_TYPES),
        teamId: z.uuid().nullable().optional(),
        options: options.optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageFields(context.workspaceRole);
      const created = await createField(context.db, input);
      if (created) {
        publishFields(context, input.workspaceId, created.id);
        await audit(context, {
          workspaceId: input.workspaceId,
          action: "field.created",
          target: { type: "field", id: created.id, name: created.name },
          data: { type: created.type },
        });
      }
      return created;
    }),

  update: protectedProcedure
    .input(
      z.object({
        workspaceId,
        fieldId,
        name: name.optional(),
        options: options.optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageFields(context.workspaceRole);
      const updated = await updateField(context.db, input);
      publishFields(context, input.workspaceId, input.fieldId);
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "field.changed",
        target: { type: "field", id: input.fieldId, name: updated?.name },
        data: {
          name: input.name,
          options: input.options?.map((option) => option.name),
        },
      });
      return updated;
    }),

  /** Deletes the field and every issue's value for it. */
  delete: protectedProcedure
    .input(z.object({ workspaceId, fieldId }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageFields(context.workspaceRole);
      const deleted = await deleteField(context.db, input);
      context.publish(input.workspaceId, {
        entity: "field",
        action: "deleted",
        id: deleted.id,
        actorId: context.session.user.id,
        teamId: deleted.teamId,
      });
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "field.deleted",
        target: { type: "field", id: deleted.id, name: deleted.name },
      });
      return { id: deleted.id };
    }),

  /** An issue's values, as { fieldId, value }. */
  values: protectedProcedure
    .input(z.object({ workspaceId, issueId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      await assertIssueVisible(
        context.db,
        context.access,
        input.workspaceId,
        input.issueId
      );
      return listIssueFieldValues(context.db, input);
    }),

  /**
   * Sets an issue's value, or clears it with null. Select fields take an
   * option's id or name.
   */
  setValue: protectedProcedure
    .input(z.object({ workspaceId, issueId: z.uuid(), fieldId, value }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      await assertIssueVisible(
        context.db,
        context.access,
        input.workspaceId,
        input.issueId
      );
      const result = await setIssueFieldValue(context.db, {
        ...input,
        actorId: context.session.user.id,
      });
      if (result.changed) {
        context.publish(input.workspaceId, {
          entity: "issue",
          action: "updated",
          id: input.issueId,
          actorId: context.session.user.id,
        });
      }
      return result;
    }),
};

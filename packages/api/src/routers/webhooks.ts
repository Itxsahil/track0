import { z } from "zod";
import { audit } from "../audit";
import type { Context } from "../context";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import { assertNotApiKey } from "../services/api-keys";
import {
  assertCanManageWebhooks,
  createWebhook,
  deleteWebhook,
  listDeliveries,
  listWebhooks,
  redeliver,
  revealWebhookSecret,
  rotateWebhookSecret,
  sendTestDelivery,
  updateWebhook,
  WEBHOOK_EVENTS,
} from "../services/webhooks";

const workspaceId = z.string().min(1);
const id = z.uuid();
const url = z.string().trim().min(1).max(2000);
const description = z.string().trim().max(200);
const events = z.array(z.enum(WEBHOOK_EVENTS)).max(WEBHOOK_EVENTS.length);

function allowPrivate(context: Context) {
  return context.webhooksAllowPrivateUrls === true;
}

/** Every webhook procedure is for workspace owners and admins. */
export const webhooksRouter = {
  list: protectedProcedure
    .input(z.object({ workspaceId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertCanManageWebhooks(context.workspaceRole);
      return listWebhooks(context.db, input.workspaceId);
    }),

  /** Returns the webhook with its signing secret. */
  create: protectedProcedure
    .input(
      z.object({
        workspaceId,
        url,
        description: description.optional(),
        events: events.optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageWebhooks(context.workspaceRole);
      const created = await createWebhook(context.db, {
        ...input,
        actorId: context.session.user.id,
        allowPrivateUrls: allowPrivate(context),
      });
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "webhook.created",
        target: { type: "webhook", id: created.id, name: created.url },
        data: { events: created.events },
      });
      return created;
    }),

  update: protectedProcedure
    .input(
      z.object({
        workspaceId,
        id,
        url: url.optional(),
        description: description.nullable().optional(),
        events: events.optional(),
        enabled: z.boolean().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageWebhooks(context.workspaceRole);
      const updated = await updateWebhook(context.db, {
        ...input,
        allowPrivateUrls: allowPrivate(context),
      });
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "webhook.changed",
        target: { type: "webhook", id: input.id, name: updated?.url },
        data: {
          url: input.url,
          events: input.events,
          enabled: input.enabled,
        },
      });
      return updated;
    }),

  delete: protectedProcedure
    .input(z.object({ workspaceId, id }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertCanManageWebhooks(context.workspaceRole);
      const deleted = await deleteWebhook(context.db, input);
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "webhook.deleted",
        target: { type: "webhook", id: deleted.id, name: deleted.url },
      });
      return { id: deleted.id };
    }),

  revealSecret: protectedProcedure
    .input(z.object({ workspaceId, id }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertNotApiKey(context.apiKey);
      assertCanManageWebhooks(context.workspaceRole);
      const revealed = await revealWebhookSecret(context.db, input);
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "webhook.secret_revealed",
        target: { type: "webhook", id: input.id },
      });
      return revealed;
    }),

  rotateSecret: protectedProcedure
    .input(z.object({ workspaceId, id }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertNotApiKey(context.apiKey);
      assertCanManageWebhooks(context.workspaceRole);
      const rotated = await rotateWebhookSecret(context.db, input);
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "webhook.secret_rotated",
        target: { type: "webhook", id: input.id },
      });
      return rotated;
    }),

  /** The latest 50 deliveries, newest first. */
  deliveries: protectedProcedure
    .input(z.object({ workspaceId, webhookId: id }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertCanManageWebhooks(context.workspaceRole);
      return listDeliveries(context.db, input);
    }),

  redeliver: protectedProcedure
    .input(z.object({ workspaceId, deliveryId: id }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertCanManageWebhooks(context.workspaceRole);
      return redeliver(context.db, input);
    }),

  /** Queues a "ping" delivery to check the receiver. */
  test: protectedProcedure
    .input(z.object({ workspaceId, id }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertCanManageWebhooks(context.workspaceRole);
      return sendTestDelivery(context.db, input);
    }),
};

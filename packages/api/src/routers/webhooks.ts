import { z } from "zod";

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
    .handler(({ context, input }) => {
      assertCanManageWebhooks(context.workspaceRole);
      return createWebhook(context.db, {
        ...input,
        actorId: context.session.user.id,
        allowPrivateUrls: allowPrivate(context),
      });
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
    .handler(({ context, input }) => {
      assertCanManageWebhooks(context.workspaceRole);
      return updateWebhook(context.db, {
        ...input,
        allowPrivateUrls: allowPrivate(context),
      });
    }),

  delete: protectedProcedure
    .input(z.object({ workspaceId, id }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertCanManageWebhooks(context.workspaceRole);
      return deleteWebhook(context.db, input);
    }),

  revealSecret: protectedProcedure
    .input(z.object({ workspaceId, id }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertNotApiKey(context.apiKey);
      assertCanManageWebhooks(context.workspaceRole);
      return revealWebhookSecret(context.db, input);
    }),

  rotateSecret: protectedProcedure
    .input(z.object({ workspaceId, id }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertNotApiKey(context.apiKey);
      assertCanManageWebhooks(context.workspaceRole);
      return rotateWebhookSecret(context.db, input);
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

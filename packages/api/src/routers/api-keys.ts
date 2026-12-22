import { z } from "zod";

import { assertNotGuest } from "../access";
import { audit } from "../audit";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import {
  assertNotApiKey,
  createApiKey,
  listApiKeys,
  revokeApiKey,
} from "../services/api-keys";

const workspaceId = z.string().min(1);

export const apiKeysRouter = {
  /** Your keys; owners and admins see everyone's. */
  list: protectedProcedure
    .input(z.object({ workspaceId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      listApiKeys(context.db, {
        workspaceId: input.workspaceId,
        userId: context.session.user.id,
        role: context.workspaceRole,
      })
    ),

  /** Returns the key once, in `secret`. */
  create: protectedProcedure
    .input(z.object({ workspaceId, name: z.string().trim().min(1).max(60) }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertNotApiKey(context.apiKey);
      assertNotGuest(context.access);
      const created = await createApiKey(context.db, {
        workspaceId: input.workspaceId,
        userId: context.session.user.id,
        name: input.name,
      });
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "api_key.created",
        target: {
          type: "api_key",
          id: created.id,
          name: `${created.name} (${created.prefix}…)`,
        },
      });
      return created;
    }),

  revoke: protectedProcedure
    .input(z.object({ workspaceId, id: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertNotApiKey(context.apiKey);
      const revoked = await revokeApiKey(context.db, {
        ...input,
        userId: context.session.user.id,
        role: context.workspaceRole,
      });
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "api_key.revoked",
        target: {
          type: "api_key",
          id: revoked.id,
          name: `${revoked.name} (${revoked.prefix}…)`,
        },
      });
      return { id: revoked.id };
    }),
};

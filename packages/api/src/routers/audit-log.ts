import { z } from "zod";

import { assertNotGuest } from "../access";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import {
  AUDIT_AREAS,
  assertCanReadAuditLog,
  listAuditLog,
} from "../services/audit-log";

export const auditLogRouter = {
  /**
   * Who changed what in the workspace's settings and access, newest
   * first. Owners and admins only.
   */
  list: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string().min(1),
        area: z.enum(AUDIT_AREAS).optional(),
        actorId: z.string().min(1).optional(),
        cursor: z.string().max(500).optional(),
        limit: z.int().min(1).max(200).optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertNotGuest(context.access);
      assertCanReadAuditLog(context.workspaceRole);
      return listAuditLog(context.db, input);
    }),
};

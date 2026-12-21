import { z } from "zod";

import { protectedProcedure, requireWorkspaceMember } from "../index";
import { listMembers } from "../services/workspaces";

export const workspacesRouter = {
  members: protectedProcedure
    .input(z.object({ workspaceId: z.string().min(1) }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      listMembers(context.db, input.workspaceId)
    ),
};

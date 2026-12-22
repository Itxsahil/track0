import { z } from "zod";

import { protectedProcedure, requireWorkspaceMember } from "../index";
import { listMembers } from "../services/workspaces";

export const workspacesRouter = {
  members: protectedProcedure
    .input(z.object({ workspaceId: z.string().min(1) }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const members = await listMembers(context.db, input.workspaceId);
      // Guests are outsiders: they see names, not email addresses.
      return context.access.role === "guest"
        ? members.map((member) => ({ ...member, email: "" }))
        : members;
    }),
};

import { z } from "zod";

import { assertNotGuest } from "../access";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import {
  disconnectGitHub,
  githubInstallUrl,
  isGitHubConfigured,
  listGitHubInstallations,
} from "../services/github";

const workspaceId = z.string().min(1);

export const integrationsRouter = {
  /** Whether GitHub is set up on this server, and what's connected. */
  github: protectedProcedure
    .input(z.object({ workspaceId }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertNotGuest(context.access);
      const settings = context.github;
      const configured = settings ? isGitHubConfigured(settings) : false;
      return {
        configured,
        installUrl:
          settings && configured
            ? githubInstallUrl(settings, settings.stateSecret, {
                workspaceId: input.workspaceId,
                userId: context.session.user.id,
                role: context.workspaceRole,
              })
            : null,
        installations: await listGitHubInstallations(
          context.db,
          input.workspaceId
        ),
      };
    }),

  disconnectGitHub: protectedProcedure
    .input(z.object({ workspaceId, id: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      disconnectGitHub(context.db, { ...input, role: context.workspaceRole })
    ),
};

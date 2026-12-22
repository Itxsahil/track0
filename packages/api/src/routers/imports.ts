import { z } from "zod";
import { assertNotGuest } from "../access";
import { audit, teamName } from "../audit";
import type { Context } from "../context";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import { badRequest } from "../services/errors";
import {
  assertCanImport,
  createImportJob,
  listImportJobs,
  runImport,
} from "../services/importers/core";
import { jiraIssues, normalizeJiraSite } from "../services/importers/jira";
import { linearIssues } from "../services/importers/linear";
import type { IssuePages } from "../services/importers/types";

const workspaceId = z.string().min(1);
const teamId = z.uuid();

/**
 * Starts a run in the background and returns its job right away. The
 * credentials live only in this run's memory; they're never stored.
 */
async function start(
  context: Context & { session: NonNullable<Context["session"]> },
  input: {
    pages: IssuePages;
    source: "linear" | "jira";
    sourceName: string;
    teamId: string;
    workspaceId: string;
  }
) {
  const actorId = context.session.user.id;
  const job = await createImportJob(context.db, { ...input, actorId });
  // Not awaited: the import keeps going after this request returns.
  // runImport records any failure on the job itself.
  runImport(context.db, { ...input, actorId, jobId: job.id })
    .then(() =>
      context.publish(input.workspaceId, {
        entity: "issue",
        action: "created",
        id: job.id,
        actorId,
      })
    )
    .catch((error: unknown) => {
      console.error(`[import] ${job.id} failed to finish`, error);
    });
  await audit(context, {
    workspaceId: input.workspaceId,
    action: "import.started",
    target: { type: "import", id: job.id, name: input.sourceName },
    data: {
      source: input.source,
      team: await teamName(context.db, input.teamId),
    },
  });
  return job;
}

export const importsRouter = {
  list: protectedProcedure
    .input(z.object({ workspaceId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertNotGuest(context.access);
      return listImportJobs(context.db, input.workspaceId);
    }),

  /** Copies a Linear team's issues, with a personal API key. */
  startLinear: protectedProcedure
    .input(
      z.object({
        workspaceId,
        teamId,
        apiKey: z.string().trim().min(10).max(200),
        teamKey: z.string().trim().toUpperCase().min(1).max(10),
      })
    )
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertCanImport(context.workspaceRole);
      return start(context, {
        workspaceId: input.workspaceId,
        teamId: input.teamId,
        source: "linear",
        sourceName: input.teamKey,
        pages: linearIssues({ apiKey: input.apiKey, teamKey: input.teamKey }),
      });
    }),

  /** Copies a Jira Cloud project's issues, with an email and API token. */
  startJira: protectedProcedure
    .input(
      z.object({
        workspaceId,
        teamId,
        site: z.string().trim().min(1).max(200),
        email: z.email(),
        apiToken: z.string().trim().min(10).max(500),
        projectKey: z.string().trim().toUpperCase().min(1).max(20),
      })
    )
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertCanImport(context.workspaceRole);
      // Check the address before starting, so a typo fails right away.
      let site: string;
      try {
        site = normalizeJiraSite(input.site);
      } catch (error) {
        throw badRequest(
          error instanceof Error ? error.message : "That address won't work"
        );
      }
      return start(context, {
        workspaceId: input.workspaceId,
        teamId: input.teamId,
        source: "jira",
        sourceName: `${new URL(site).hostname} ${input.projectKey}`,
        pages: jiraIssues({
          site,
          email: input.email,
          apiToken: input.apiToken,
          projectKey: input.projectKey,
        }),
      });
    }),
};

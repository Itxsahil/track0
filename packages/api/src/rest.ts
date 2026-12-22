import { call, ORPCError } from "@orpc/server";
import { z } from "zod";

import { protectedProcedure } from "./index";
import type { KeyContext } from "./key-resolver";
import { createResolver, PRIORITIES } from "./key-resolver";
import { appRouter } from "./routers/index";

/**
 * Friendlier routes for the public API, next to the procedure-style ones:
 * GET /api/v1/issues/ENG-12 and so on. An API key belongs to one
 * workspace, so none of them takes a workspaceId, and they take names
 * (team keys, state names, "me", people) rather than ids. Each one calls
 * the same procedure the app uses, so every access check still applies.
 */

const keyProcedure = protectedProcedure.use(({ context, next }) => {
  if (!context.apiKey) {
    throw new ORPCError("UNAUTHORIZED", {
      message: "These routes take an API key: Authorization: Bearer t0_…",
    });
  }
  return next({ context: { apiKey: context.apiKey } });
});

const identifier = z.string().trim().min(3).max(20);
const priority = z.enum(PRIORITIES);
const TAGS = ["REST"];

function setup(context: KeyContext) {
  const resolve = createResolver(context);
  const options = { context };
  const { workspaceId } = resolve;
  return { resolve, options, workspaceId };
}

export const restRouter = {
  me: keyProcedure
    .route({
      method: "GET",
      path: "/me",
      summary: "Who this key acts as, and the workspace's teams",
      tags: TAGS,
    })
    .handler(async ({ context }) => {
      const { resolve } = setup(context);
      const teams = await resolve.loadTeams();
      return {
        user: { id: context.session.user.id, name: context.session.user.name },
        workspaceId: resolve.workspaceId,
        teams: await Promise.all(
          teams.map(async (team) => ({
            key: team.key,
            name: team.name,
            states: (await resolve.loadStates(team.id)).map((state) => ({
              name: state.name,
              category: state.category,
            })),
          }))
        ),
      };
    }),

  listTeams: keyProcedure
    .route({ method: "GET", path: "/teams", summary: "Teams", tags: TAGS })
    .handler(({ context }) => setup(context).resolve.loadTeams()),

  listIssues: keyProcedure
    .route({
      method: "GET",
      path: "/issues",
      summary: "Issues, filtered with a TQL query",
      description:
        "For example ?query=assignee:me is:open sort:priority&team=ENG&limit=50.",
      tags: TAGS,
    })
    .input(
      z.object({
        query: z.string().max(1000).optional(),
        team: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(1000).optional(),
      })
    )
    .handler(async ({ context, input }) => {
      const { resolve, options, workspaceId } = setup(context);
      const team = input.team ? await resolve.team(input.team) : undefined;
      return call(
        appRouter.issues.list,
        {
          workspaceId,
          teamId: team?.id,
          query: input.query,
          limit: input.limit ?? 50,
        },
        options
      );
    }),

  getIssue: keyProcedure
    .route({
      method: "GET",
      path: "/issues/{identifier}",
      summary: "One issue, by identifier",
      tags: TAGS,
    })
    .input(z.object({ identifier }))
    .handler(({ context, input }) =>
      setup(context).resolve.issue(input.identifier)
    ),

  createIssue: keyProcedure
    .route({
      method: "POST",
      path: "/issues",
      summary: "Create an issue",
      successStatus: 201,
      tags: TAGS,
    })
    .input(
      z.object({
        team: z.string().describe("Team key, such as ENG"),
        title: z.string().trim().min(1).max(500),
        description: z.string().max(100_000).optional(),
        priority: priority.optional(),
        state: z.string().optional().describe("State name, such as Todo"),
        assignee: z.string().optional().describe('"me", a name or an email'),
        parent: identifier.optional().describe("Parent issue, such as ENG-3"),
      })
    )
    .handler(async ({ context, input }) => {
      const { resolve, options, workspaceId } = setup(context);
      const team = await resolve.team(input.team);
      const [state, assigneeId, parent] = await Promise.all([
        input.state ? resolve.state(team.id, input.state) : undefined,
        input.assignee === undefined
          ? undefined
          : resolve.person(input.assignee),
        input.parent ? resolve.issue(input.parent) : undefined,
      ]);
      return call(
        appRouter.issues.create,
        {
          workspaceId,
          teamId: team.id,
          title: input.title,
          description: input.description,
          priority:
            input.priority === undefined
              ? undefined
              : PRIORITIES.indexOf(input.priority),
          stateId: state?.id,
          assigneeId,
          parentId: parent?.id,
        },
        options
      );
    }),

  updateIssue: keyProcedure
    .route({
      method: "PATCH",
      path: "/issues/{identifier}",
      summary: "Change an issue",
      description:
        "Send only what changes. assignee and dueDate take null to clear them.",
      tags: TAGS,
    })
    .input(
      z.object({
        identifier,
        title: z.string().trim().min(1).max(500).optional(),
        description: z.string().max(100_000).nullable().optional(),
        priority: priority.optional(),
        state: z.string().optional(),
        assignee: z.string().nullable().optional(),
        dueDate: z.iso.date().nullable().optional(),
      })
    )
    .handler(async ({ context, input }) => {
      const { resolve, options, workspaceId } = setup(context);
      const current = await resolve.issue(input.identifier);
      const [state, assigneeId] = await Promise.all([
        input.state ? resolve.state(current.teamId, input.state) : undefined,
        input.assignee === undefined
          ? undefined
          : resolve.person(input.assignee),
      ]);
      return call(
        appRouter.issues.update,
        {
          workspaceId,
          issueId: current.id,
          title: input.title,
          description: input.description,
          priority:
            input.priority === undefined
              ? undefined
              : PRIORITIES.indexOf(input.priority),
          stateId: state?.id,
          assigneeId,
          dueDate: input.dueDate,
        },
        options
      );
    }),

  listComments: keyProcedure
    .route({
      method: "GET",
      path: "/issues/{identifier}/comments",
      summary: "An issue's comments",
      tags: TAGS,
    })
    .input(z.object({ identifier }))
    .handler(async ({ context, input }) => {
      const { resolve, options, workspaceId } = setup(context);
      const current = await resolve.issue(input.identifier);
      return call(
        appRouter.comments.list,
        { workspaceId, issueId: current.id },
        options
      );
    }),

  addComment: keyProcedure
    .route({
      method: "POST",
      path: "/issues/{identifier}/comments",
      summary: "Comment on an issue (Markdown)",
      successStatus: 201,
      tags: TAGS,
    })
    .input(z.object({ identifier, body: z.string().trim().min(1).max(20_000) }))
    .handler(async ({ context, input }) => {
      const { resolve, options, workspaceId } = setup(context);
      const current = await resolve.issue(input.identifier);
      return call(
        appRouter.comments.create,
        { workspaceId, issueId: current.id, body: input.body },
        options
      );
    }),
};

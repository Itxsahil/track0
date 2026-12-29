import { createBuilder, defineQueries, defineQuery } from "@rocicorp/zero";
import { z } from "zod";

import type { ZeroContext } from "./context";
import { teamVisibleTo } from "./permissions";
import { schema } from "./schema";

export const zql = createBuilder(schema);

const workspaceArgs = z.object({ workspaceId: z.string().min(1) });
const teamArgs = workspaceArgs.extend({ teamId: z.uuid() });
const issueArgs = workspaceArgs.extend({ issueId: z.uuid() });

/**
 * The workspace a query reads, or one that matches nothing when this
 * sign-in isn't one the workspace allows: the person is asked to sign in
 * again, and nothing syncs meanwhile.
 */
function reachable(workspaceId: string, ctx: ZeroContext) {
  return ctx.blockedWorkspaceIds?.includes(workspaceId) ? "" : workspaceId;
}

/**
 * Issues someone may see in a workspace, with what a list row or board
 * card shows: the team (for ENG-142), the state, labels, sub-issue
 * progress and open blockers. Archived issues stay out.
 *
 * Sub-issues and blockers can sit in another team, and Zero sends every
 * related row whole to the browser, so they pass the same team check:
 * an issue in a private team never reaches someone outside it, not even
 * as another issue's sub-issue or blocker.
 */
function visibleIssues(workspaceId: string, userId: string) {
  const visible = teamVisibleTo(userId);
  return zql.issue
    .where("workspaceId", workspaceId)
    .where("archivedAt", "IS", null)
    .whereExists("team", (team) => team.where(visible))
    .related("team")
    .related("state")
    .related("issueLabels")
    .related("children", (children) =>
      children
        .where("archivedAt", "IS", null)
        .whereExists("team", (team) => team.where(visible))
    )
    .related("incomingRelations", (relations) =>
      relations
        .where("type", "blocks")
        .whereExists("source", (source) =>
          source.whereExists("team", (team) => team.where(visible))
        )
        .related("source")
    )
    .orderBy("sortOrder", "asc")
    .orderBy("id", "asc");
}

/**
 * Every query the browser may ask zero-cache for. The API runs the same
 * definitions with the verified user, so permissions live here: a query
 * returns only rows the user may see, and nothing for a workspace they
 * aren't in.
 */
export const queries = defineQueries({
  issues: {
    /**
     * Every visible issue in a workspace. The web app preloads it, so
     * switching teams and filters reads from the browser.
     */
    workspace: defineQuery(workspaceArgs, ({ args, ctx }) =>
      visibleIssues(reachable(args.workspaceId, ctx), ctx.userId)
    ),
    /** One team's issues, for its list and board. */
    team: defineQuery(teamArgs, ({ args, ctx }) =>
      visibleIssues(reachable(args.workspaceId, ctx), ctx.userId).where(
        "teamId",
        args.teamId
      )
    ),
    /** The issue a page like ENG-142 shows. */
    byNumber: defineQuery(
      teamArgs.extend({ number: z.int().positive() }),
      ({ args, ctx }) =>
        visibleIssues(reachable(args.workspaceId, ctx), ctx.userId)
          .where("teamId", args.teamId)
          .where("number", args.number)
          .one()
    ),
    byId: defineQuery(issueArgs, ({ args, ctx }) =>
      visibleIssues(reachable(args.workspaceId, ctx), ctx.userId)
        .where("id", args.issueId)
        .one()
    ),
    /** An issue's sub-issues, in board order. */
    children: defineQuery(issueArgs, ({ args, ctx }) =>
      visibleIssues(reachable(args.workspaceId, ctx), ctx.userId).where(
        "parentId",
        args.issueId
      )
    ),
    /** What the person asking is assigned, across teams. */
    mine: defineQuery(workspaceArgs, ({ args, ctx }) =>
      visibleIssues(reachable(args.workspaceId, ctx), ctx.userId).where(
        "assigneeId",
        ctx.userId
      )
    ),
  },
  teams: {
    /** The teams someone can see in a workspace, with their states. */
    visible: defineQuery(workspaceArgs, ({ args, ctx }) =>
      zql.team
        .where("workspaceId", reachable(args.workspaceId, ctx))
        .where(teamVisibleTo(ctx.userId))
        .related("states", (states) => states.orderBy("position", "asc"))
        .orderBy("name", "asc")
    ),
  },
});

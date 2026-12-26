import { z } from "zod";
import type { TeamAccess } from "../access";
import {
  assertIssueVisible,
  assertTeamVisible,
  canSeeTeam,
  visibleTeamIds,
} from "../access";
import type { Context } from "../context";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import { isAgent } from "../services/agents";
import { linkAttachments } from "../services/attachments";
import { notFound } from "../services/errors";
import { listIssuePullRequests } from "../services/github";
import {
  createIssue,
  getIssueById,
  getIssueByIdentifier,
  listIssueActivity,
  listIssues,
  moveIssue,
  setIssueArchived,
  setIssueLabels,
  updateIssue,
} from "../services/issues";
import {
  addRelation,
  listRelations,
  relationEnds,
  removeRelation,
} from "../services/relations";
import { searchIssues } from "../services/search";
import { compileTql, loadQueryVocabulary, MAX_QUERY_LENGTH } from "../tql";

const workspaceId = z.string().min(1);
const issueId = z.uuid();
const title = z.string().trim().min(1).max(500);
const description = z.string().max(100_000).nullable();
/** 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
const priority = z.int().min(0).max(4);
const userId = z.string().min(1);

interface Guarded {
  context: Context & { access: TeamAccess };
  input: { issueId: string; workspaceId: string };
}

/** Every procedure about one issue checks its team first. */
function assertVisible({ context, input }: Guarded) {
  return assertIssueVisible(
    context.db,
    context.access,
    input.workspaceId,
    input.issueId
  );
}

/** Hides an issue from a team the caller can't see, as if it didn't exist. */
function visibleOrNotFound<T extends { teamId: string }>(
  access: TeamAccess,
  found: T | undefined
): T {
  if (!(found && canSeeTeam(access, found.teamId))) {
    throw notFound("Issue");
  }
  return found;
}

export const issuesRouter = {
  list: protectedProcedure
    .input(
      z.object({
        workspaceId,
        teamId: z.uuid().optional(),
        stateId: z.uuid().optional(),
        assigneeId: userId.nullable().optional(),
        labelId: z.uuid().optional(),
        priority: priority.optional(),
        cycleId: z.uuid().nullable().optional(),
        projectId: z.uuid().nullable().optional(),
        milestoneId: z.uuid().optional(),
        parentId: z.uuid().optional(),
        includeArchived: z.boolean().optional(),
        /** Leave out issues waiting in triage, as team views do. */
        excludeTriage: z.boolean().optional(),
        limit: z.int().min(1).max(1000).optional(),
        /** TQL, such as `assignee:me label:bug -state:Done sort:priority`. */
        query: z.string().max(MAX_QUERY_LENGTH).optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      if (input.teamId) {
        assertTeamVisible(context.access, input.teamId);
      }
      const { query, ...filters } = input;
      const compiled = query
        ? await compileTql(query, {
            db: context.db,
            access: context.access,
            userId: context.session.user.id,
            workspaceId: input.workspaceId,
            now: new Date(),
          })
        : undefined;
      return listIssues(context.db, {
        ...filters,
        compiled,
        teamIds: visibleTeamIds(context.access),
      });
    }),

  /** Names a TQL query can use (teams, states, labels…), for suggestions. */
  queryVocabulary: protectedProcedure
    .input(z.object({ workspaceId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      loadQueryVocabulary({
        db: context.db,
        access: context.access,
        userId: context.session.user.id,
        workspaceId: input.workspaceId,
        now: new Date(),
      })
    ),

  /** Full-text and fuzzy search over titles, descriptions and comments. */
  search: protectedProcedure
    .input(
      z.object({
        workspaceId,
        query: z.string().trim().min(1).max(200),
        teamId: z.uuid().optional(),
        includeArchived: z.boolean().optional(),
        limit: z.int().min(1).max(100).optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      if (input.teamId) {
        assertTeamVisible(context.access, input.teamId);
      }
      return searchIssues(context.db, {
        ...input,
        teamIds: visibleTeamIds(context.access),
      });
    }),

  get: protectedProcedure
    .input(z.object({ workspaceId, identifier: z.string().min(3).max(20) }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) =>
      visibleOrNotFound(
        context.access,
        await getIssueByIdentifier(
          context.db,
          input.workspaceId,
          input.identifier
        )
      )
    ),

  getById: protectedProcedure
    .input(z.object({ workspaceId, issueId }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) =>
      visibleOrNotFound(
        context.access,
        await getIssueById(context.db, input.workspaceId, input.issueId)
      )
    ),

  activity: protectedProcedure
    .input(z.object({ workspaceId, issueId }))
    .use(requireWorkspaceMember)
    .handler(async (options) => {
      await assertVisible(options);
      return listIssueActivity(
        options.context.db,
        options.input.workspaceId,
        options.input.issueId
      );
    }),

  create: protectedProcedure
    .input(
      z.object({
        workspaceId,
        teamId: z.uuid(),
        title,
        description: description.optional(),
        priority: priority.optional(),
        stateId: z.uuid().optional(),
        assigneeId: userId.nullable().optional(),
        parentId: z.uuid().nullable().optional(),
        cycleId: z.uuid().nullable().optional(),
        projectId: z.uuid().nullable().optional(),
        milestoneId: z.uuid().nullable().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertTeamVisible(context.access, input.teamId);
      if (input.parentId) {
        await assertIssueVisible(
          context.db,
          context.access,
          input.workspaceId,
          input.parentId
        );
      }
      const actorId = context.session.user.id;
      // Guests and agents always go through triage, where a team uses it.
      const alwaysTriage =
        context.access.role === "guest" ||
        (await isAgent(context.db, input.workspaceId, actorId));
      const created = await createIssue(context.db, {
        ...input,
        actorId,
        alwaysTriage,
      });
      await linkAttachments(context.db, {
        actorId,
        issueId: created.id,
        markdown: input.description,
        workspaceId: input.workspaceId,
      });
      context.publish(input.workspaceId, {
        entity: "issue",
        action: "created",
        id: created.id,
        actorId,
      });
      return created;
    }),

  update: protectedProcedure
    .input(
      z.object({
        workspaceId,
        issueId,
        title: title.optional(),
        description: description.optional(),
        priority: priority.optional(),
        stateId: z.uuid().optional(),
        assigneeId: userId.nullable().optional(),
        parentId: z.uuid().nullable().optional(),
        cycleId: z.uuid().nullable().optional(),
        projectId: z.uuid().nullable().optional(),
        milestoneId: z.uuid().nullable().optional(),
        dueDate: z.iso.date().nullable().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      await assertVisible({ context, input });
      if (input.parentId) {
        await assertIssueVisible(
          context.db,
          context.access,
          input.workspaceId,
          input.parentId
        );
      }
      const actorId = context.session.user.id;
      const updated = await updateIssue(context.db, { ...input, actorId });
      await linkAttachments(context.db, {
        actorId,
        issueId: updated.id,
        markdown: input.description,
        workspaceId: input.workspaceId,
      });
      context.publish(input.workspaceId, {
        entity: "issue",
        action: "updated",
        id: updated.id,
        actorId,
      });
      return updated;
    }),

  move: protectedProcedure
    .input(
      z.object({
        workspaceId,
        issueId,
        stateId: z.uuid().optional(),
        previousId: z.uuid().nullable().optional(),
        nextId: z.uuid().nullable().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      await assertVisible({ context, input });
      const actorId = context.session.user.id;
      const moved = await moveIssue(context.db, { ...input, actorId });
      context.publish(input.workspaceId, {
        entity: "issue",
        action: "updated",
        id: moved.id,
        actorId,
      });
      return moved;
    }),

  setArchived: protectedProcedure
    .input(z.object({ workspaceId, issueId, archived: z.boolean() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      await assertVisible({ context, input });
      const actorId = context.session.user.id;
      const result = await setIssueArchived(context.db, { ...input, actorId });
      context.publish(input.workspaceId, {
        entity: "issue",
        action: "updated",
        id: result.id,
        actorId,
      });
      return result;
    }),

  setLabels: protectedProcedure
    .input(
      z.object({ workspaceId, issueId, labelIds: z.array(z.uuid()).max(50) })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      await assertVisible({ context, input });
      const actorId = context.session.user.id;
      const result = await setIssueLabels(context.db, { ...input, actorId });
      context.publish(input.workspaceId, {
        entity: "issue",
        action: "updated",
        id: result.id,
        actorId,
      });
      return result;
    }),

  /** Pull requests linked from GitHub. */
  pullRequests: protectedProcedure
    .input(z.object({ workspaceId, issueId }))
    .use(requireWorkspaceMember)
    .handler(async (options) => {
      await assertVisible(options);
      return listIssuePullRequests(
        options.context.db,
        options.input.workspaceId,
        options.input.issueId
      );
    }),

  relations: protectedProcedure
    .input(z.object({ workspaceId, issueId }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      await assertVisible({ context, input });
      const relations = await listRelations(
        context.db,
        input.workspaceId,
        input.issueId
      );
      // Related issues in teams the caller can't see stay hidden.
      return relations.filter((relation) =>
        canSeeTeam(context.access, relation.issue.teamId)
      );
    }),

  addRelation: protectedProcedure
    .input(
      z.object({
        workspaceId,
        issueId,
        relatedIssueId: issueId,
        kind: z.enum(["blocks", "blocked_by", "duplicate_of", "related"]),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      await assertVisible({ context, input });
      await assertIssueVisible(
        context.db,
        context.access,
        input.workspaceId,
        input.relatedIssueId
      );
      const actorId = context.session.user.id;
      const result = await addRelation(context.db, { ...input, actorId });
      for (const id of result.issueIds) {
        context.publish(input.workspaceId, {
          entity: "issue",
          action: "updated",
          id,
          actorId,
        });
      }
      return result.relations;
    }),

  removeRelation: protectedProcedure
    .input(z.object({ workspaceId, relationId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const ends = await relationEnds(
        context.db,
        input.workspaceId,
        input.relationId
      );
      await Promise.all(
        ends.map((id) =>
          assertIssueVisible(context.db, context.access, input.workspaceId, id)
        )
      );
      const actorId = context.session.user.id;
      const result = await removeRelation(context.db, { ...input, actorId });
      for (const id of result.issueIds) {
        context.publish(input.workspaceId, {
          entity: "issue",
          action: "updated",
          id,
          actorId,
        });
      }
      return { id: result.id };
    }),
};

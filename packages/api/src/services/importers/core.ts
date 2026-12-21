import { ORPCError } from "@orpc/server";
import type { Database } from "@track0/db";
import { member, user } from "@track0/db/schema/auth";
import {
  comment,
  importedIssue,
  importJob,
  issue,
  issueEvent,
  issueLabel,
  label,
  team,
  workflowState,
} from "@track0/db/schema/tracker";
import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";

import { isUniqueViolation, notFound } from "../errors";
import { lifecycleFor, topOfColumnKey } from "../issues";
import type { Executor, WorkspaceRole } from "../workspaces";
import type { ImportedIssue, IssuePages } from "./types";
import { ImportProblem } from "./types";

type Source = (typeof importJob.$inferSelect)["source"];
type StateRow = typeof workflowState.$inferSelect;

const LABEL_COLOR = "#95a2b3";

export function assertCanImport(role: WorkspaceRole) {
  if (role !== "owner" && role !== "admin") {
    throw new ORPCError("FORBIDDEN", {
      message: "Only workspace owners and admins can import issues",
    });
  }
}

export function listImportJobs(db: Executor, workspaceId: string) {
  return db
    .select({
      id: importJob.id,
      teamId: importJob.teamId,
      source: importJob.source,
      sourceName: importJob.sourceName,
      status: importJob.status,
      importedCount: importJob.importedCount,
      skippedCount: importJob.skippedCount,
      error: importJob.error,
      createdAt: importJob.createdAt,
      finishedAt: importJob.finishedAt,
    })
    .from(importJob)
    .where(eq(importJob.workspaceId, workspaceId))
    .orderBy(desc(importJob.createdAt))
    .limit(20);
}

export interface CreateImportJobInput {
  actorId: string;
  source: Source;
  sourceName: string;
  teamId: string;
  workspaceId: string;
}

/** Records a new run; refuses while another run from the same source is going. */
export async function createImportJob(
  db: Database,
  input: CreateImportJobInput
) {
  const [target] = await db
    .select({ id: team.id })
    .from(team)
    .where(
      and(eq(team.id, input.teamId), eq(team.workspaceId, input.workspaceId))
    )
    .limit(1);
  if (!target) {
    throw notFound("Team");
  }
  const [running] = await db
    .select({ id: importJob.id })
    .from(importJob)
    .where(
      and(
        eq(importJob.workspaceId, input.workspaceId),
        eq(importJob.source, input.source),
        eq(importJob.status, "running")
      )
    )
    .limit(1);
  if (running) {
    throw new ORPCError("CONFLICT", {
      message: "An import from there is already running",
    });
  }
  // The partial unique index catches two starts that pass the check above
  // at the same moment.
  const [created] = await db
    .insert(importJob)
    .values({
      workspaceId: input.workspaceId,
      teamId: input.teamId,
      source: input.source,
      sourceName: input.sourceName,
      createdById: input.actorId,
    })
    .returning({ id: importJob.id })
    .catch((error: unknown) => {
      if (isUniqueViolation(error)) {
        throw new ORPCError("CONFLICT", {
          message: "An import from there is already running",
        });
      }
      throw error;
    });
  if (!created) {
    throw new Error("Import job insert returned no row");
  }
  return created;
}

/** What every issue of one run needs: states, people and labels. */
interface ImportContext {
  actorId: string;
  jobId: string;
  labels: Map<string, string>;
  membersByEmail: Map<string, string>;
  /** Imported issues whose parent is set once every page is in. */
  parents: { issueId: string; parentExternalId: string }[];
  source: Source;
  states: StateRow[];
  teamId: string;
  workspaceId: string;
}

async function loadContext(
  db: Database,
  input: {
    actorId: string;
    jobId: string;
    source: Source;
    teamId: string;
    workspaceId: string;
  }
): Promise<ImportContext> {
  const states = await db
    .select()
    .from(workflowState)
    .where(eq(workflowState.teamId, input.teamId))
    .orderBy(asc(workflowState.position));
  const people = await db
    .select({ id: user.id, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.organizationId, input.workspaceId));
  const existingLabels = await db
    .select({ id: label.id, name: label.name })
    .from(label)
    .where(
      and(
        eq(label.workspaceId, input.workspaceId),
        or(isNull(label.teamId), eq(label.teamId, input.teamId))
      )
    );
  return {
    ...input,
    states,
    membersByEmail: new Map(
      people.map((person) => [person.email.toLowerCase(), person.id])
    ),
    labels: new Map(
      existingLabels.map((row) => [row.name.toLowerCase(), row.id])
    ),
    parents: [],
  };
}

/** Same name if the team has it, else the first state of the same kind. */
function stateFor(context: ImportContext, item: ImportedIssue): StateRow {
  const byName = context.states.find(
    (candidate) => candidate.name.toLowerCase() === item.stateName.toLowerCase()
  );
  const byCategory = context.states.find(
    (candidate) => candidate.category === item.stateCategory
  );
  const state = byName ?? byCategory ?? context.states[0];
  if (!state) {
    throw new Error("The team has no workflow states");
  }
  return state;
}

async function labelIdsFor(
  tx: Executor,
  context: ImportContext,
  names: string[]
): Promise<string[]> {
  // One entry per label, case ignored, in the order the source lists them.
  const wanted = new Map<string, string>();
  for (const raw of names) {
    const name = raw.trim().slice(0, 50);
    const key = name.toLowerCase();
    if (name && !wanted.has(key)) {
      wanted.set(key, name);
    }
  }
  const missing = [...wanted]
    .filter(([key]) => !context.labels.has(key))
    .map(([, name]) => name);
  if (missing.length > 0) {
    // New labels go on the team, so they don't crowd other teams' pickers.
    await tx
      .insert(label)
      .values(
        missing.map((name) => ({
          workspaceId: context.workspaceId,
          teamId: context.teamId,
          name,
          color: LABEL_COLOR,
        }))
      )
      .onConflictDoNothing();
    // Read them back, including any another import created meanwhile.
    const rows = await tx
      .select({ id: label.id, name: label.name })
      .from(label)
      .where(
        and(
          eq(label.workspaceId, context.workspaceId),
          eq(label.teamId, context.teamId),
          inArray(label.name, missing)
        )
      );
    for (const row of rows) {
      context.labels.set(row.name.toLowerCase(), row.id);
    }
  }
  const ids: string[] = [];
  for (const key of wanted.keys()) {
    const id = context.labels.get(key);
    if (id && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
}

function commentBody(
  context: ImportContext,
  item: ImportedIssue["comments"][number]
): { authorId: string | null; body: string } {
  const authorId = item.authorEmail
    ? (context.membersByEmail.get(item.authorEmail.toLowerCase()) ?? null)
    : null;
  if (authorId) {
    return { authorId, body: item.body };
  }
  // Someone who isn't in the workspace: keep their name with the text.
  const name = item.authorName ?? item.authorEmail ?? "Someone";
  return { authorId: null, body: `*${name} wrote:*\n\n${item.body}` };
}

/** Imports one issue unless an earlier run already did. */
/** Remembers an issue's parent, to set once every page is in. */
function queueParent(
  context: ImportContext,
  issueId: string,
  item: ImportedIssue
) {
  if (item.parentExternalId) {
    context.parents.push({ issueId, parentExternalId: item.parentExternalId });
  }
}

async function importOne(
  db: Database,
  context: ImportContext,
  item: ImportedIssue
): Promise<"imported" | "skipped"> {
  return await db.transaction(async (tx) => {
    const [seen] = await tx
      .select({ issueId: importedIssue.issueId })
      .from(importedIssue)
      .where(
        and(
          eq(importedIssue.workspaceId, context.workspaceId),
          eq(importedIssue.source, context.source),
          eq(importedIssue.externalId, item.externalId)
        )
      )
      .limit(1);
    if (seen) {
      // An earlier run may have stopped before it set parents.
      queueParent(context, seen.issueId, item);
      return "skipped";
    }
    const [counter] = await tx
      .update(team)
      .set({ issueSeq: sql`${team.issueSeq} + 1` })
      .where(eq(team.id, context.teamId))
      .returning({ number: team.issueSeq });
    if (!counter) {
      throw notFound("Team");
    }
    const state = stateFor(context, item);
    // The source's own dates, so cycle time and history stay true.
    const when =
      item.completedAt ?? item.canceledAt ?? item.startedAt ?? item.createdAt;
    const [created] = await tx
      .insert(issue)
      .values({
        workspaceId: context.workspaceId,
        teamId: context.teamId,
        number: counter.number,
        title: item.title.slice(0, 500) || item.identifier,
        description: item.description?.slice(0, 100_000) ?? null,
        stateId: state.id,
        priority: Math.min(Math.max(Math.trunc(item.priority), 0), 4),
        estimate: item.estimate,
        dueDate: item.dueDate,
        assigneeId: item.assigneeEmail
          ? (context.membersByEmail.get(item.assigneeEmail.toLowerCase()) ??
            null)
          : null,
        creatorId: context.actorId,
        sortOrder: await topOfColumnKey(tx, context.teamId, state.id),
        ...lifecycleFor(state.category, { startedAt: item.startedAt }, when),
        createdAt: item.createdAt,
      })
      .returning({ id: issue.id });
    if (!created) {
      throw new Error("Issue insert returned no row");
    }
    await tx.insert(importedIssue).values({
      workspaceId: context.workspaceId,
      source: context.source,
      externalId: item.externalId,
      issueId: created.id,
    });
    const labelIds = await labelIdsFor(tx, context, item.labels);
    if (labelIds.length > 0) {
      await tx
        .insert(issueLabel)
        .values(labelIds.map((labelId) => ({ issueId: created.id, labelId })));
    }
    const comments = item.comments.filter((entry) => entry.body.trim());
    if (comments.length > 0) {
      await tx.insert(comment).values(
        comments.map((entry) => ({
          workspaceId: context.workspaceId,
          issueId: created.id,
          ...commentBody(context, entry),
          createdAt: entry.createdAt,
        }))
      );
    }
    // One history entry; no "created" or "commented" events, so an import
    // doesn't flood anyone's inbox.
    await tx.insert(issueEvent).values({
      workspaceId: context.workspaceId,
      issueId: created.id,
      actorId: context.actorId,
      type: "imported",
      data: {
        source: context.source,
        identifier: item.identifier,
        url: item.url,
      },
      processedAt: new Date(),
    });
    queueParent(context, created.id, item);
    return "imported";
  });
}

/** Sets parents once every page is in, so order in the source doesn't matter. */
async function linkParents(db: Database, context: ImportContext) {
  if (context.parents.length === 0) {
    return;
  }
  const mapped = await db
    .select({
      externalId: importedIssue.externalId,
      issueId: importedIssue.issueId,
    })
    .from(importedIssue)
    .where(
      and(
        eq(importedIssue.workspaceId, context.workspaceId),
        eq(importedIssue.source, context.source),
        inArray(
          importedIssue.externalId,
          context.parents.map((entry) => entry.parentExternalId)
        )
      )
    );
  const byExternal = new Map(
    mapped.map((row) => [row.externalId, row.issueId])
  );
  await Promise.all(
    context.parents.map(async (entry) => {
      const parentId = byExternal.get(entry.parentExternalId);
      if (parentId && parentId !== entry.issueId) {
        // Never replaces a parent someone set in track0 after an import.
        await db
          .update(issue)
          .set({ parentId })
          .where(and(eq(issue.id, entry.issueId), isNull(issue.parentId)));
      }
    })
  );
}

export interface RunImportInput {
  actorId: string;
  jobId: string;
  pages: IssuePages;
  source: Source;
  teamId: string;
  workspaceId: string;
}

/**
 * Copies issues page by page into the team, updating the job as it goes.
 * Never throws: a failure is recorded on the job, with the reason when the
 * person can fix it (a wrong key, a missing project).
 */
export async function runImport(db: Database, input: RunImportInput) {
  let imported = 0;
  let skipped = 0;
  try {
    const context = await loadContext(db, input);
    const importItem = async (item: ImportedIssue) => {
      const outcome = await importOne(db, context, item);
      if (outcome === "imported") {
        imported += 1;
      } else {
        skipped += 1;
      }
    };
    // One at a time, in order: issue numbers follow the source's
    // creation order.
    const importPage = (page: ImportedIssue[]) =>
      page.reduce<Promise<void>>(
        (previous, item) => previous.then(() => importItem(item)),
        Promise.resolve()
      );
    for await (const page of input.pages) {
      await importPage(page);
      await db
        .update(importJob)
        .set({ importedCount: imported, skippedCount: skipped })
        .where(eq(importJob.id, input.jobId));
    }
    await linkParents(db, context);
    await db
      .update(importJob)
      .set({
        status: "completed",
        importedCount: imported,
        skippedCount: skipped,
        finishedAt: new Date(),
      })
      .where(eq(importJob.id, input.jobId));
  } catch (error) {
    if (!(error instanceof ImportProblem)) {
      console.error(`[import] ${input.jobId} failed`, error);
    }
    await db
      .update(importJob)
      .set({
        status: "failed",
        importedCount: imported,
        skippedCount: skipped,
        error:
          error instanceof ImportProblem
            ? error.message
            : "The import stopped because of an error. Issues copied so far are kept; running it again carries on.",
        finishedAt: new Date(),
      })
      .where(eq(importJob.id, input.jobId));
  }
}

const STALE_MS = 15 * 60 * 1000;

/**
 * Marks runs that made no progress for a while as failed, such as ones a
 * server restart cut short. Running again picks up where they stopped.
 */
export async function failStaleImports(db: Database, now = new Date()) {
  await db
    .update(importJob)
    .set({
      status: "failed",
      error:
        "The import stopped (the server may have restarted). Run it again to carry on.",
      finishedAt: now,
    })
    .where(
      and(
        eq(importJob.status, "running"),
        lt(importJob.updatedAt, new Date(now.getTime() - STALE_MS))
      )
    );
}

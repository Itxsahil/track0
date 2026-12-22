import type { Database } from "@track0/db";
import {
  issue,
  issueEvent,
  project,
  projectMilestone,
  projectTeam,
  team,
  workflowState,
} from "@track0/db/schema/tracker";
import type { SQL } from "drizzle-orm";
import { and, asc, eq, inArray, max, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";

import { badRequest, notFound } from "./errors";
import type { Executor } from "./workspaces";
import { isMember } from "./workspaces";

type ProjectRow = typeof project.$inferSelect;
export type ProjectStatus = ProjectRow["status"];

/** Issue counts for a progress bar, for issues matching `scope`. */
function progressFields(scope: SQL) {
  return {
    issueCount: sql<number>`(
      select count(*)::int from ${issue}
      where ${scope} and ${issue.archivedAt} is null
    )`,
    startedCount: sql<number>`(
      select count(*)::int from ${issue}
      join ${workflowState} on ${workflowState.id} = ${issue.stateId}
      where ${scope} and ${issue.archivedAt} is null
        and ${workflowState.category} = 'started'
    )`,
    completedCount: sql<number>`(
      select count(*)::int from ${issue}
      join ${workflowState} on ${workflowState.id} = ${issue.stateId}
      where ${scope} and ${issue.archivedAt} is null
        and ${workflowState.category} = 'completed'
    )`,
  };
}

const projectFields = {
  id: project.id,
  name: project.name,
  description: project.description,
  status: project.status,
  leadId: project.leadId,
  startDate: project.startDate,
  targetDate: project.targetDate,
  completedAt: project.completedAt,
  canceledAt: project.canceledAt,
  createdAt: project.createdAt,
  updatedAt: project.updatedAt,
  teamIds: sql<string[]>`coalesce((
    select array_agg(${projectTeam.teamId}::text order by ${projectTeam.teamId})
    from ${projectTeam} where ${projectTeam.projectId} = ${project.id}
  ), '{}')`,
  ...progressFields(sql`${issue.projectId} = ${project.id}`),
};

const milestoneFields = {
  id: projectMilestone.id,
  projectId: projectMilestone.projectId,
  name: projectMilestone.name,
  description: projectMilestone.description,
  targetDate: projectMilestone.targetDate,
  sortOrder: projectMilestone.sortOrder,
  createdAt: projectMilestone.createdAt,
  ...progressFields(sql`${issue.milestoneId} = ${projectMilestone.id}`),
};

export interface ListProjectsInput {
  status?: ProjectStatus;
  /** Only projects this team takes part in. */
  teamId?: string;
  workspaceId: string;
}

export function listProjects(db: Executor, input: ListProjectsInput) {
  const filters: SQL[] = [eq(project.workspaceId, input.workspaceId)];
  if (input.status) {
    filters.push(eq(project.status, input.status));
  }
  if (input.teamId) {
    filters.push(
      sql`exists (select 1 from ${projectTeam} where ${projectTeam.projectId} = ${project.id} and ${projectTeam.teamId} = ${input.teamId})`
    );
  }
  return db
    .select(projectFields)
    .from(project)
    .where(and(...filters))
    .orderBy(
      sql`${project.targetDate} asc nulls last`,
      asc(project.name),
      asc(project.id)
    );
}

/** Milestones of several projects, for the roadmap. */
export function listMilestonesOf(db: Executor, projectIds: string[]) {
  if (projectIds.length === 0) {
    return Promise.resolve([]);
  }
  return db
    .select(milestoneFields)
    .from(projectMilestone)
    .where(inArray(projectMilestone.projectId, projectIds))
    .orderBy(asc(projectMilestone.sortOrder), asc(projectMilestone.id));
}

function listMilestones(db: Executor, projectId: string) {
  return db
    .select(milestoneFields)
    .from(projectMilestone)
    .where(eq(projectMilestone.projectId, projectId))
    .orderBy(asc(projectMilestone.sortOrder), asc(projectMilestone.id));
}

/** A project with its milestones, in order. */
export async function getProject(
  db: Executor,
  workspaceId: string,
  projectId: string
) {
  const [row] = await db
    .select(projectFields)
    .from(project)
    .where(and(eq(project.id, projectId), eq(project.workspaceId, workspaceId)))
    .limit(1);
  if (!row) {
    throw notFound("Project");
  }
  return { ...row, milestones: await listMilestones(db, projectId) };
}

/** completed_at and canceled_at follow the status. */
function lifecycleFor(
  status: ProjectStatus,
  current: Pick<ProjectRow, "completedAt" | "canceledAt"> | null,
  now: Date
): Pick<ProjectRow, "completedAt" | "canceledAt"> {
  return {
    completedAt: status === "completed" ? (current?.completedAt ?? now) : null,
    canceledAt: status === "canceled" ? (current?.canceledAt ?? now) : null,
  };
}

async function assertLead(
  tx: Executor,
  workspaceId: string,
  leadId: string | null | undefined
) {
  if (leadId && !(await isMember(tx, workspaceId, leadId))) {
    throw badRequest("The lead isn't a member of this workspace");
  }
}

async function assertTeams(
  tx: Executor,
  workspaceId: string,
  teamIds: string[]
) {
  if (teamIds.length === 0) {
    throw badRequest("A project needs at least one team");
  }
  const found = await tx
    .select({ id: team.id })
    .from(team)
    .where(and(inArray(team.id, teamIds), eq(team.workspaceId, workspaceId)));
  if (found.length !== teamIds.length) {
    throw notFound("Team");
  }
}

function assertDates(
  startDate: string | null | undefined,
  targetDate: string | null | undefined
) {
  if (startDate && targetDate && startDate > targetDate) {
    throw badRequest("The start date has to be on or before the target date");
  }
}

export interface CreateProjectInput {
  description?: string | null;
  leadId?: string | null;
  name: string;
  startDate?: string | null;
  status?: ProjectStatus;
  targetDate?: string | null;
  teamIds: string[];
  workspaceId: string;
}

export async function createProject(db: Database, input: CreateProjectInput) {
  const teamIds = [...new Set(input.teamIds)];
  assertDates(input.startDate, input.targetDate);
  return await db.transaction(async (tx) => {
    await assertTeams(tx, input.workspaceId, teamIds);
    await assertLead(tx, input.workspaceId, input.leadId);
    const status = input.status ?? "planned";
    const [created] = await tx
      .insert(project)
      .values({
        workspaceId: input.workspaceId,
        name: input.name,
        description: input.description ?? null,
        status,
        leadId: input.leadId ?? null,
        startDate: input.startDate ?? null,
        targetDate: input.targetDate ?? null,
        ...lifecycleFor(status, null, new Date()),
      })
      .returning({ id: project.id });
    if (!created) {
      throw new Error("Project insert returned no row");
    }
    await tx
      .insert(projectTeam)
      .values(teamIds.map((teamId) => ({ projectId: created.id, teamId })));
    return getProject(tx, input.workspaceId, created.id);
  });
}

async function lockProject(
  tx: Executor,
  workspaceId: string,
  projectId: string
) {
  const [row] = await tx
    .select()
    .from(project)
    .where(and(eq(project.id, projectId), eq(project.workspaceId, workspaceId)))
    .for("update");
  if (!row) {
    throw notFound("Project");
  }
  return row;
}

/** Replaces a project's teams; a team that still has issues in it stays. */
async function setProjectTeams(
  tx: Executor,
  current: ProjectRow,
  teamIds: string[]
) {
  await assertTeams(tx, current.workspaceId, teamIds);
  const existing = await tx
    .select({ teamId: projectTeam.teamId })
    .from(projectTeam)
    .where(eq(projectTeam.projectId, current.id));
  const had = new Set(existing.map((row) => row.teamId));
  const removed = [...had].filter((id) => !teamIds.includes(id));
  const added = teamIds.filter((id) => !had.has(id));
  if (removed.length > 0) {
    const [blocking] = await tx
      .select({ key: team.key, count: sql<number>`count(*)::int` })
      .from(issue)
      .innerJoin(team, eq(team.id, issue.teamId))
      .where(
        and(eq(issue.projectId, current.id), inArray(issue.teamId, removed))
      )
      .groupBy(team.key)
      .limit(1);
    if (blocking) {
      throw badRequest(
        `${blocking.count} ${blocking.key} issues are still in this project. Move them out before removing the team.`
      );
    }
    await tx
      .delete(projectTeam)
      .where(
        and(
          eq(projectTeam.projectId, current.id),
          inArray(projectTeam.teamId, removed)
        )
      );
  }
  if (added.length > 0) {
    await tx
      .insert(projectTeam)
      .values(added.map((teamId) => ({ projectId: current.id, teamId })));
  }
}

export interface UpdateProjectInput {
  description?: string | null;
  leadId?: string | null;
  name?: string;
  projectId: string;
  startDate?: string | null;
  status?: ProjectStatus;
  targetDate?: string | null;
  teamIds?: string[];
  workspaceId: string;
}

export function updateProject(db: Database, input: UpdateProjectInput) {
  return db.transaction(async (tx) => {
    const current = await lockProject(tx, input.workspaceId, input.projectId);
    const startDate =
      input.startDate === undefined ? current.startDate : input.startDate;
    const targetDate =
      input.targetDate === undefined ? current.targetDate : input.targetDate;
    assertDates(startDate, targetDate);
    if (input.leadId !== undefined) {
      await assertLead(tx, input.workspaceId, input.leadId);
    }
    const status = input.status ?? current.status;
    await tx
      .update(project)
      .set({
        name: input.name ?? current.name,
        description:
          input.description === undefined
            ? current.description
            : input.description,
        leadId: input.leadId === undefined ? current.leadId : input.leadId,
        startDate,
        targetDate,
        status,
        ...lifecycleFor(status, current, new Date()),
      })
      .where(eq(project.id, current.id));
    if (input.teamIds) {
      await setProjectTeams(tx, current, [...new Set(input.teamIds)]);
    }
    return getProject(tx, input.workspaceId, current.id);
  });
}

/**
 * Deletes a project. Its issues stay in their teams; each one logs that it
 * left the project.
 */
export function deleteProject(
  db: Database,
  input: { actorId: string; projectId: string; workspaceId: string }
) {
  return db.transaction(async (tx) => {
    const current = await lockProject(tx, input.workspaceId, input.projectId);
    const moved = await tx
      .update(issue)
      .set({ projectId: null, milestoneId: null })
      .where(eq(issue.projectId, current.id))
      .returning({ id: issue.id });
    if (moved.length > 0) {
      await tx.insert(issueEvent).values(
        moved.map((row) => ({
          workspaceId: input.workspaceId,
          issueId: row.id,
          actorId: input.actorId,
          type: "project_changed",
          data: { from: current.id, to: null },
        }))
      );
    }
    await tx.delete(project).where(eq(project.id, current.id));
    return { id: current.id, issueIds: moved.map((row) => row.id) };
  });
}

export interface CreateMilestoneInput {
  description?: string | null;
  name: string;
  projectId: string;
  targetDate?: string | null;
  workspaceId: string;
}

/** Adds a milestone after the project's last one. */
export function createMilestone(db: Database, input: CreateMilestoneInput) {
  return db.transaction(async (tx) => {
    const current = await lockProject(tx, input.workspaceId, input.projectId);
    const [last] = await tx
      .select({ key: max(projectMilestone.sortOrder) })
      .from(projectMilestone)
      .where(eq(projectMilestone.projectId, current.id));
    const [created] = await tx
      .insert(projectMilestone)
      .values({
        workspaceId: input.workspaceId,
        projectId: current.id,
        name: input.name,
        description: input.description ?? null,
        targetDate: input.targetDate ?? null,
        sortOrder: generateKeyBetween(last?.key ?? null, null),
      })
      .returning({ id: projectMilestone.id });
    if (!created) {
      throw new Error("Milestone insert returned no row");
    }
    // Touch the project so lists sorted by update time notice.
    await tx
      .update(project)
      .set({ updatedAt: new Date() })
      .where(eq(project.id, current.id));
    return getMilestone(tx, input.workspaceId, created.id);
  });
}

async function getMilestone(
  db: Executor,
  workspaceId: string,
  milestoneId: string
) {
  const [row] = await db
    .select(milestoneFields)
    .from(projectMilestone)
    .where(
      and(
        eq(projectMilestone.id, milestoneId),
        eq(projectMilestone.workspaceId, workspaceId)
      )
    )
    .limit(1);
  if (!row) {
    throw notFound("Milestone");
  }
  return row;
}

export interface UpdateMilestoneInput {
  description?: string | null;
  milestoneId: string;
  name?: string;
  targetDate?: string | null;
  workspaceId: string;
}

export async function updateMilestone(
  db: Database,
  input: UpdateMilestoneInput
) {
  const [updated] = await db
    .update(projectMilestone)
    .set({
      name: input.name,
      description: input.description,
      targetDate: input.targetDate,
    })
    .where(
      and(
        eq(projectMilestone.id, input.milestoneId),
        eq(projectMilestone.workspaceId, input.workspaceId)
      )
    )
    .returning({ id: projectMilestone.id });
  if (!updated) {
    throw notFound("Milestone");
  }
  return getMilestone(db, input.workspaceId, updated.id);
}

/** Deletes a milestone; its issues stay in the project. */
export function deleteMilestone(
  db: Database,
  input: { actorId: string; milestoneId: string; workspaceId: string }
) {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(projectMilestone)
      .where(
        and(
          eq(projectMilestone.id, input.milestoneId),
          eq(projectMilestone.workspaceId, input.workspaceId)
        )
      )
      .for("update");
    if (!current) {
      throw notFound("Milestone");
    }
    const moved = await tx
      .update(issue)
      .set({ milestoneId: null })
      .where(eq(issue.milestoneId, current.id))
      .returning({ id: issue.id });
    if (moved.length > 0) {
      await tx.insert(issueEvent).values(
        moved.map((row) => ({
          workspaceId: input.workspaceId,
          issueId: row.id,
          actorId: input.actorId,
          type: "milestone_changed",
          data: { from: current.id, to: null },
        }))
      );
    }
    await tx
      .delete(projectMilestone)
      .where(eq(projectMilestone.id, current.id));
    return {
      id: current.id,
      projectId: current.projectId,
      issueIds: moved.map((row) => row.id),
    };
  });
}

/** Checks that an issue of `teamId` may join this project. */
export async function assertProjectForTeam(
  tx: Executor,
  workspaceId: string,
  teamId: string,
  projectId: string
) {
  const [row] = await tx
    .select({
      id: project.id,
      inTeam: sql<boolean>`exists (
        select 1 from ${projectTeam}
        where ${projectTeam.projectId} = ${project.id}
          and ${projectTeam.teamId} = ${teamId}
      )`,
    })
    .from(project)
    .where(and(eq(project.id, projectId), eq(project.workspaceId, workspaceId)))
    .limit(1);
  if (!row) {
    throw notFound("Project");
  }
  if (!row.inTeam) {
    throw badRequest("This issue's team isn't part of that project");
  }
}

/** Checks that a milestone belongs to the given project. */
export async function assertMilestoneInProject(
  tx: Executor,
  workspaceId: string,
  projectId: string | null,
  milestoneId: string
) {
  const [row] = await tx
    .select({ projectId: projectMilestone.projectId })
    .from(projectMilestone)
    .where(
      and(
        eq(projectMilestone.id, milestoneId),
        eq(projectMilestone.workspaceId, workspaceId)
      )
    )
    .limit(1);
  if (!row) {
    throw notFound("Milestone");
  }
  if (row.projectId !== projectId) {
    throw badRequest("That milestone belongs to another project");
  }
}

import {
  boolean,
  createSchema,
  enumeration,
  json,
  number,
  relationships,
  string,
  table,
} from "@rocicorp/zero";

/**
 * The part of the database that syncs to the browser. Each table and
 * column here must also be in the track0_zero publication (see the
 * zero_publication migration). Timestamps and dates arrive as
 * milliseconds since the epoch.
 */

export type StateCategory =
  "backlog" | "unstarted" | "started" | "completed" | "canceled";

export type RelationType = "blocks" | "duplicate" | "related";

/** Hours to finish an issue, keyed by priority: "1" urgent … "4" low. */
export type SlaHours = Partial<Record<"1" | "2" | "3" | "4", number | null>>;

/** Workspace membership (Better Auth's member table). */
const member = table("member")
  .columns({
    id: string(),
    workspaceId: string().from("organization_id"),
    userId: string().from("user_id"),
    role: string(),
  })
  .primaryKey("id");

const team = table("team")
  .columns({
    id: string(),
    workspaceId: string().from("workspace_id"),
    key: string(),
    name: string(),
    private: boolean(),
    triageEnabled: boolean().from("triage_enabled"),
    cyclesEnabled: boolean().from("cycles_enabled"),
    slaHours: json<SlaHours>().from("sla_hours"),
    createdAt: number().from("created_at"),
    updatedAt: number().from("updated_at"),
  })
  .primaryKey("id");

const teamMember = table("teamMember")
  .from("team_member")
  .columns({
    teamId: string().from("team_id"),
    userId: string().from("user_id"),
    workspaceId: string().from("workspace_id"),
    createdAt: number().from("created_at"),
  })
  .primaryKey("teamId", "userId");

const workflowState = table("workflowState")
  .from("workflow_state")
  .columns({
    id: string(),
    workspaceId: string().from("workspace_id"),
    teamId: string().from("team_id"),
    name: string(),
    category: enumeration<StateCategory>(),
    color: string(),
    position: number(),
    createdAt: number().from("created_at"),
    updatedAt: number().from("updated_at"),
  })
  .primaryKey("id");

const label = table("label")
  .columns({
    id: string(),
    workspaceId: string().from("workspace_id"),
    teamId: string().from("team_id").optional(),
    name: string(),
    color: string(),
    createdAt: number().from("created_at"),
    updatedAt: number().from("updated_at"),
  })
  .primaryKey("id");

const issue = table("issue")
  .columns({
    id: string(),
    workspaceId: string().from("workspace_id"),
    teamId: string().from("team_id"),
    number: number(),
    title: string(),
    description: string().optional(),
    stateId: string().from("state_id"),
    priority: number(),
    assigneeId: string().from("assignee_id").optional(),
    creatorId: string().from("creator_id").optional(),
    parentId: string().from("parent_id").optional(),
    cycleId: string().from("cycle_id").optional(),
    projectId: string().from("project_id").optional(),
    milestoneId: string().from("milestone_id").optional(),
    sortOrder: string().from("sort_order"),
    estimate: number().optional(),
    dueDate: number().from("due_date").optional(),
    startedAt: number().from("started_at").optional(),
    completedAt: number().from("completed_at").optional(),
    canceledAt: number().from("canceled_at").optional(),
    archivedAt: number().from("archived_at").optional(),
    inTriage: boolean().from("in_triage"),
    snoozedUntil: number().from("snoozed_until").optional(),
    slaStartedAt: number().from("sla_started_at").optional(),
    slaDueAt: number().from("sla_due_at").optional(),
    slaWarnedAt: number().from("sla_warned_at").optional(),
    slaBreachedAt: number().from("sla_breached_at").optional(),
    createdAt: number().from("created_at"),
    updatedAt: number().from("updated_at"),
  })
  .primaryKey("id");

const issueLabel = table("issueLabel")
  .from("issue_label")
  .columns({
    issueId: string().from("issue_id"),
    labelId: string().from("label_id"),
  })
  .primaryKey("issueId", "labelId");

const issueRelation = table("issueRelation")
  .from("issue_relation")
  .columns({
    id: string(),
    workspaceId: string().from("workspace_id"),
    issueId: string().from("issue_id"),
    relatedIssueId: string().from("related_issue_id"),
    type: enumeration<RelationType>(),
    creatorId: string().from("creator_id").optional(),
    createdAt: number().from("created_at"),
  })
  .primaryKey("id");

const teamRelationships = relationships(team, ({ many }) => ({
  /** Everyone in the team's workspace, with their role. */
  workspaceMembers: many({
    sourceField: ["workspaceId"],
    destField: ["workspaceId"],
    destSchema: member,
  }),
  /** People who joined the team itself. */
  teamMembers: many({
    sourceField: ["id"],
    destField: ["teamId"],
    destSchema: teamMember,
  }),
  states: many({
    sourceField: ["id"],
    destField: ["teamId"],
    destSchema: workflowState,
  }),
}));

const issueRelationships = relationships(issue, ({ one, many }) => ({
  team: one({
    sourceField: ["teamId"],
    destField: ["id"],
    destSchema: team,
  }),
  state: one({
    sourceField: ["stateId"],
    destField: ["id"],
    destSchema: workflowState,
  }),
  issueLabels: many({
    sourceField: ["id"],
    destField: ["issueId"],
    destSchema: issueLabel,
  }),
  children: many({
    sourceField: ["id"],
    destField: ["parentId"],
    destSchema: issue,
  }),
  /** Relations pointing at this issue, such as "X blocks this". */
  incomingRelations: many({
    sourceField: ["id"],
    destField: ["relatedIssueId"],
    destSchema: issueRelation,
  }),
}));

const issueRelationRelationships = relationships(issueRelation, ({ one }) => ({
  /** The issue on the issue_id side: the blocker, for "blocks". */
  source: one({
    sourceField: ["issueId"],
    destField: ["id"],
    destSchema: issue,
  }),
}));

export const schema = createSchema({
  tables: [
    member,
    team,
    teamMember,
    workflowState,
    label,
    issue,
    issueLabel,
    issueRelation,
  ],
  relationships: [
    teamRelationships,
    issueRelationships,
    issueRelationRelationships,
  ],
  // Mutations go through track0's own mutators, never raw table writes.
  enableLegacyMutators: false,
  enableLegacyQueries: false,
});

export type Schema = typeof schema;

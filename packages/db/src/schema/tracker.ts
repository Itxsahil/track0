import type { SQL } from "drizzle-orm";
import { defineRelationsPart, sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { organization, user } from "./auth";

// Every tracker table carries workspace_id (a Better Auth organization id),
// so each query can be scoped to one workspace.

/**
 * Fractional-index keys ("a0", "a0V", …) must compare byte by byte. The
 * database's default collation (such as en_US) ignores case and punctuation
 * when sorting, which would scramble the order, so use the "C" collation.
 */
const sortKey = customType<{ data: string }>({
  dataType: () => 'text COLLATE "C"',
});

/** Postgres full-text search document, filled by a generated column. */
const tsvector = customType<{ data: string }>({
  dataType: () => "tsvector",
});

/**
 * Search uses the "simple" text configuration: no stemming or stop words,
 * so it works the same in every language, and prefix matching ("logi:*")
 * still finds "login". pg_trgm handles typos in titles.
 */
const searchDocument = (weighted: SQL) =>
  tsvector("search_vector").generatedAlwaysAs(weighted);

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
};

/**
 * Teams rename and add workflow states freely. Reports, cycles and
 * automations only look at the category.
 */
export const stateCategory = pgEnum("state_category", [
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
]);

/** Hours to finish an issue, keyed by priority: "1" urgent … "4" low. */
export type SlaHours = Partial<Record<"1" | "2" | "3" | "4", number | null>>;

export const team = pgTable(
  "team",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Prefix of issue identifiers, such as ENG in ENG-142. */
    key: text("key").notNull(),
    name: text("name").notNull(),
    /** Last issue number handed out. Incremented under a row lock. */
    issueSeq: integer("issue_seq").default(0).notNull(),
    /** Turns on cycles (sprints) and their automatic rollover. */
    cyclesEnabled: boolean("cycles_enabled").default(false).notNull(),
    /** Length of each new cycle, in weeks. */
    cycleDurationWeeks: smallint("cycle_duration_weeks").default(2).notNull(),
    /** How many future cycles to keep planned ahead of the current one. */
    upcomingCycleCount: smallint("upcoming_cycle_count").default(2).notNull(),
    /**
     * IANA time zone, such as "Asia/Kolkata". The team's cycles start and
     * end at midnight here, and their dates read the same for everyone.
     */
    timeZone: text("time_zone").default("UTC").notNull(),
    /** Last cycle number handed out, like issue_seq. */
    cycleSeq: integer("cycle_seq").default(0).notNull(),
    /**
     * A private team and its issues are seen only by its members and by
     * workspace owners and admins.
     */
    private: boolean("private").default(false).notNull(),
    /**
     * New issues filed without a chosen state, and every issue a guest or
     * agent files, wait in the team's triage queue until someone accepts,
     * declines or snoozes them.
     */
    triageEnabled: boolean("triage_enabled").default(false).notNull(),
    /**
     * Hours to finish an issue, by priority ("1" urgent … "4" low). A
     * missing or null entry means no deadline for that priority.
     */
    slaHours: jsonb("sla_hours").$type<SlaHours>().default({}).notNull(),
    ...timestamps,
  },
  (table) => [
    unique("team_workspace_key_unique").on(table.workspaceId, table.key),
    check("team_key_format", sql`${table.key} ~ '^[A-Z][A-Z0-9]{1,6}$'`),
    check(
      "team_cycle_duration_range",
      sql`${table.cycleDurationWeeks} BETWEEN 1 AND 8`
    ),
    check(
      "team_upcoming_cycle_range",
      sql`${table.upcomingCycleCount} BETWEEN 0 AND 6`
    ),
  ]
);

/**
 * A team's sprint. Cycles of one team never overlap. When a cycle ends,
 * its unfinished issues move to the next one and completed_at is set.
 */
export const cycle = pgTable(
  "cycle",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    teamId: uuid("team_id")
      .notNull()
      .references(() => team.id, { onDelete: "cascade" }),
    /** Per-team number: Cycle 7. */
    number: integer("number").notNull(),
    /** Optional name shown next to the number. */
    name: text("name"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    /** Exclusive: the cycle is over at this instant. */
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    /** Set when the cycle was closed and its unfinished issues rolled over. */
    completedAt: timestamp("completed_at", { withTimezone: true }),
    /** How many unfinished issues moved to the next cycle at close. */
    rolledOverCount: integer("rolled_over_count"),
    ...timestamps,
  },
  (table) => [
    unique("cycle_team_number_unique").on(table.teamId, table.number),
    index("cycle_team_starts_idx").on(table.teamId, table.startsAt),
    index("cycle_open_ends_idx")
      .on(table.endsAt)
      .where(sql`${table.completedAt} is null`),
    check("cycle_ends_after_start", sql`${table.endsAt} > ${table.startsAt}`),
  ]
);

export const workflowState = pgTable(
  "workflow_state",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    teamId: uuid("team_id")
      .notNull()
      .references(() => team.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    category: stateCategory("category").notNull(),
    color: text("color").notNull(),
    position: integer("position").notNull(),
    ...timestamps,
  },
  (table) => [
    unique("workflow_state_team_name_unique").on(table.teamId, table.name),
    index("workflow_state_team_idx").on(table.teamId),
  ]
);

/**
 * Who belongs to a team. Guests see only the teams they belong to, and
 * members see private teams only if they belong to them.
 */
export const teamMember = pgTable(
  "team_member",
  {
    teamId: uuid("team_id")
      .notNull()
      .references(() => team.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.teamId, table.userId] }),
    index("team_member_user_idx").on(table.userId, table.workspaceId),
  ]
);

/** A label with no team belongs to the whole workspace. */
export const label = pgTable(
  "label",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    teamId: uuid("team_id").references(() => team.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color").notNull(),
    ...timestamps,
  },
  (table) => [
    unique("label_scope_name_unique")
      .on(table.workspaceId, table.teamId, table.name)
      .nullsNotDistinct(),
  ]
);

/** Where a project stands. completed and canceled set their timestamps. */
export const projectStatus = pgEnum("project_status", [
  "backlog",
  "planned",
  "started",
  "paused",
  "completed",
  "canceled",
]);

/** A piece of work with a goal and a date, shared by one or more teams. */
export const project = pgTable(
  "project",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Markdown. */
    description: text("description"),
    status: projectStatus("status").default("planned").notNull(),
    leadId: text("lead_id").references(() => user.id, {
      onDelete: "set null",
    }),
    startDate: date("start_date"),
    targetDate: date("target_date"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    canceledAt: timestamp("canceled_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index("project_workspace_idx").on(table.workspaceId),
    check(
      "project_dates_in_order",
      sql`${table.startDate} is null or ${table.targetDate} is null or ${table.startDate} <= ${table.targetDate}`
    ),
  ]
);

/** The teams a project spans. Only their issues can join the project. */
export const projectTeam = pgTable(
  "project_team",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    teamId: uuid("team_id")
      .notNull()
      .references(() => team.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.teamId] }),
    index("project_team_team_idx").on(table.teamId),
  ]
);

/** A checkpoint inside a project, such as "Beta" or "Launch". */
export const projectMilestone = pgTable(
  "project_milestone",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    targetDate: date("target_date"),
    sortOrder: sortKey("sort_order").notNull(),
    ...timestamps,
  },
  (table) => [index("project_milestone_project_idx").on(table.projectId)]
);

export const issue = pgTable(
  "issue",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    teamId: uuid("team_id")
      .notNull()
      .references(() => team.id, { onDelete: "cascade" }),
    /** Per-team number: 142 in ENG-142. */
    number: integer("number").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    stateId: uuid("state_id")
      .notNull()
      .references(() => workflowState.id, { onDelete: "restrict" }),
    /** 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
    priority: smallint("priority").default(0).notNull(),
    assigneeId: text("assignee_id").references(() => user.id, {
      onDelete: "set null",
    }),
    creatorId: text("creator_id").references(() => user.id, {
      onDelete: "set null",
    }),
    parentId: uuid("parent_id"),
    cycleId: uuid("cycle_id").references(() => cycle.id, {
      onDelete: "set null",
    }),
    projectId: uuid("project_id").references(() => project.id, {
      onDelete: "set null",
    }),
    /** A milestone of the issue's project. Cleared when the project changes. */
    milestoneId: uuid("milestone_id").references(() => projectMilestone.id, {
      onDelete: "set null",
    }),
    sortOrder: sortKey("sort_order").notNull(),
    estimate: integer("estimate"),
    dueDate: date("due_date"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    canceledAt: timestamp("canceled_at", { withTimezone: true }),
    /** Archived issues are hidden from lists but keep their number. */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** Waiting in the team's triage queue. Cleared by any state change. */
    inTriage: boolean("in_triage").default(false).notNull(),
    /** Hidden from the triage queue until then. */
    snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
    /** When the SLA clock started (creation, or when it first got one). */
    slaStartedAt: timestamp("sla_started_at", { withTimezone: true }),
    /** When the issue must be done by, from the team's SLA for its priority. */
    slaDueAt: timestamp("sla_due_at", { withTimezone: true }),
    /** When track0 warned that the deadline is close (75% of the time used). */
    slaWarnedAt: timestamp("sla_warned_at", { withTimezone: true }),
    /** When the deadline passed with the issue still open. */
    slaBreachedAt: timestamp("sla_breached_at", { withTimezone: true }),
    searchVector: searchDocument(
      sql`setweight(to_tsvector('simple', coalesce(title, '')), 'A') || setweight(to_tsvector('simple', coalesce(description, '')), 'B')`
    ),
    ...timestamps,
  },
  (table) => [
    unique("issue_team_number_unique").on(table.teamId, table.number),
    foreignKey({
      name: "issue_parent_fk",
      columns: [table.parentId],
      foreignColumns: [table.id],
    }).onDelete("set null"),
    index("issue_workspace_idx").on(table.workspaceId),
    index("issue_team_state_idx").on(table.teamId, table.stateId),
    index("issue_assignee_idx").on(table.assigneeId),
    index("issue_parent_idx").on(table.parentId),
    index("issue_cycle_idx").on(table.cycleId),
    index("issue_project_idx").on(table.projectId),
    index("issue_milestone_idx").on(table.milestoneId),
    index("issue_triage_idx").on(table.teamId).where(sql`${table.inTriage}`),
    // The SLA job looks for open deadlines it hasn't flagged yet.
    index("issue_sla_due_idx")
      .on(table.slaDueAt)
      .where(sql`${table.slaBreachedAt} is null`),
    index("issue_search_idx").using("gin", table.searchVector),
    // Needs the pg_trgm extension, created in the migration that adds this.
    index("issue_title_trgm_idx").using(
      "gin",
      sql`${table.title} gin_trgm_ops`
    ),
    check("issue_priority_range", sql`${table.priority} BETWEEN 0 AND 4`),
    check("issue_not_own_parent", sql`${table.parentId} <> ${table.id}`),
  ]
);

export const issueLabel = pgTable(
  "issue_label",
  {
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issue.id, { onDelete: "cascade" }),
    labelId: uuid("label_id")
      .notNull()
      .references(() => label.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.issueId, table.labelId] }),
    index("issue_label_label_idx").on(table.labelId),
  ]
);

export const comment = pgTable(
  "comment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issue.id, { onDelete: "cascade" }),
    authorId: text("author_id").references(() => user.id, {
      onDelete: "set null",
    }),
    /** Set when an automation posted it; it then has no author. */
    automationId: uuid("automation_id").references(() => automation.id, {
      onDelete: "set null",
    }),
    body: text("body").notNull(),
    searchVector: searchDocument(
      sql`to_tsvector('simple', coalesce(body, ''))`
    ),
    ...timestamps,
  },
  (table) => [
    index("comment_issue_idx").on(table.issueId, table.createdAt),
    index("comment_search_idx").using("gin", table.searchVector),
  ]
);

/**
 * Append-only history of every change to an issue. The activity feed,
 * notifications, webhooks and analytics all read from here.
 */
export const issueEvent = pgTable(
  "issue_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issue.id, { onDelete: "cascade" }),
    actorId: text("actor_id").references(() => user.id, {
      onDelete: "set null",
    }),
    /** Such as "created", "state_changed" or "assignee_changed". */
    type: text("type").notNull(),
    /** For changes: { from, to }. */
    data: jsonb("data").$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    /** Set once notifications for this event have been created. */
    processedAt: timestamp("processed_at", { withTimezone: true }),
    /** Set once webhook deliveries for this event have been queued. */
    webhookQueuedAt: timestamp("webhook_queued_at", { withTimezone: true }),
    /** Set once automations have looked at this event. */
    automationCheckedAt: timestamp("automation_checked_at", {
      withTimezone: true,
    }),
  },
  (table) => [
    index("issue_event_issue_idx").on(table.issueId, table.createdAt),
    index("issue_event_unprocessed_idx")
      .on(table.createdAt)
      .where(sql`${table.processedAt} is null`),
    index("issue_event_webhook_pending_idx")
      .on(table.createdAt)
      .where(sql`${table.webhookQueuedAt} is null`),
    index("issue_event_automation_pending_idx")
      .on(table.createdAt)
      .where(sql`${table.automationCheckedAt} is null`),
  ]
);

/**
 * People who hear about changes to an issue. Creators, assignees and
 * commenters are subscribed automatically; anyone can opt in or out.
 */
export const issueSubscriber = pgTable(
  "issue_subscriber",
  {
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issue.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** False when the person unsubscribed; keeps auto-subscribe from re-adding them. */
    subscribed: boolean("subscribed").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.issueId, table.userId] }),
    index("issue_subscriber_user_idx").on(table.userId),
  ]
);

/** One item in someone's inbox, made from an issue_event. */
export const notification = pgTable(
  "notification",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Who the notification is for. */
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issue.id, { onDelete: "cascade" }),
    eventId: uuid("event_id").references(() => issueEvent.id, {
      onDelete: "cascade",
    }),
    actorId: text("actor_id").references(() => user.id, {
      onDelete: "set null",
    }),
    /** Such as "assigned", "comment" or "state_changed". */
    type: text("type").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().default({}).notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    /** Set when the notification went out in an email digest. */
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("notification_user_event_unique").on(table.userId, table.eventId),
    index("notification_inbox_idx").on(
      table.userId,
      table.workspaceId,
      table.createdAt
    ),
    index("notification_digest_idx")
      .on(table.userId, table.createdAt)
      .where(sql`${table.readAt} is null and ${table.emailedAt} is null`),
  ]
);

/** How often someone gets an email digest of unread notifications. */
export const emailDigest = pgEnum("email_digest", ["off", "hourly", "daily"]);

export const notificationSetting = pgTable("notification_setting", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  emailDigest: emailDigest("email_digest").default("daily").notNull(),
  lastDigestAt: timestamp("last_digest_at", { withTimezone: true }),
  ...timestamps,
});

/**
 * A workspace's sign-in rules, set by its owners and admins in Settings →
 * Security (as in Linear). No row means the defaults: every sign-in method
 * the server offers, and no approved domains.
 */
export const workspaceSecurity = pgTable("workspace_security", {
  workspaceId: text("workspace_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  /**
   * The ways in that reach this workspace ("email-code", "google",
   * "github", "passkey", "sso"), or null for all of them. Someone signed
   * in another way is asked to sign in again with one of these.
   */
  allowedMethods: text("allowed_methods").array(),
  /**
   * Email domains whose people may join without an invitation, once
   * they've proved their address: "acme.com".
   */
  approvedDomains: text("approved_domains")
    .array()
    .default(sql`'{}'::text[]`)
    .notNull(),
  ...timestamps,
});

/**
 * How two issues relate. Stored once per pair: "blocks" means issue_id
 * blocks related_issue_id, "duplicate" means issue_id duplicates
 * related_issue_id, and "related" is stored with the smaller id first.
 */
export const issueRelationType = pgEnum("issue_relation_type", [
  "blocks",
  "duplicate",
  "related",
]);

export const issueRelation = pgTable(
  "issue_relation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issue.id, { onDelete: "cascade" }),
    relatedIssueId: uuid("related_issue_id")
      .notNull()
      .references(() => issue.id, { onDelete: "cascade" }),
    type: issueRelationType("type").notNull(),
    creatorId: text("creator_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("issue_relation_pair_unique").on(
      table.issueId,
      table.relatedIssueId,
      table.type
    ),
    index("issue_relation_related_idx").on(table.relatedIssueId),
    check(
      "issue_relation_not_self",
      sql`${table.issueId} <> ${table.relatedIssueId}`
    ),
    check(
      "issue_relation_related_ordered",
      sql`${table.type} <> 'related' or ${table.issueId} < ${table.relatedIssueId}`
    ),
  ]
);

/**
 * A named set of issue filters. Shared views show for everyone in the
 * workspace; the rest only for their owner.
 */
export const savedView = pgTable(
  "saved_view",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    ownerId: text("owner_id").references(() => user.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    /** A team's view; null for a view across all teams. */
    teamId: uuid("team_id").references(() => team.id, { onDelete: "cascade" }),
    /** The filters, as the URL query the issue pages use (assignee=me&…). */
    query: text("query").default("").notNull(),
    shared: boolean("shared").default(true).notNull(),
    ...timestamps,
  },
  (table) => [index("saved_view_workspace_idx").on(table.workspaceId)]
);

/** A GitHub App installation, connected to one workspace. */
export const githubInstallation = pgTable(
  "github_installation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    installationId: bigint("installation_id", { mode: "number" }).notNull(),
    /** The GitHub user or organization the app is installed on. */
    accountLogin: text("account_login").notNull(),
    connectedById: text("connected_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("github_installation_installation_unique").on(table.installationId),
    index("github_installation_workspace_idx").on(table.workspaceId),
  ]
);

/** A pull request linked to an issue, kept up to date by webhooks. */
export const pullRequestState = pgEnum("pull_request_state", [
  "open",
  "draft",
  "closed",
  "merged",
]);

export const issuePullRequest = pgTable(
  "issue_pull_request",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issue.id, { onDelete: "cascade" }),
    /** owner/name */
    repository: text("repository").notNull(),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    url: text("url").notNull(),
    branch: text("branch").notNull(),
    authorLogin: text("author_login"),
    state: pullRequestState("state").notNull(),
    mergedAt: timestamp("merged_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    unique("issue_pull_request_unique").on(
      table.issueId,
      table.repository,
      table.number
    ),
    index("issue_pull_request_pr_idx").on(table.repository, table.number),
  ]
);

export const importSource = pgEnum("import_source", ["linear", "jira"]);
export const importStatus = pgEnum("import_status", [
  "running",
  "completed",
  "failed",
]);

/** One run of an importer, with progress the import page shows. */
export const importJob = pgTable(
  "import_job",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** The track0 team the issues go into. */
    teamId: uuid("team_id")
      .notNull()
      .references(() => team.id, { onDelete: "cascade" }),
    source: importSource("source").notNull(),
    /** Where they came from, such as the Linear team key or Jira project. */
    sourceName: text("source_name").notNull(),
    status: importStatus("status").default("running").notNull(),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    importedCount: integer("imported_count").default(0).notNull(),
    /** Issues seen before, from an earlier run, and left alone. */
    skippedCount: integer("skipped_count").default(0).notNull(),
    error: text("error"),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index("import_job_workspace_idx").on(table.workspaceId),
    // At most one running import per source in a workspace.
    uniqueIndex("import_job_one_running_idx")
      .on(table.workspaceId, table.source)
      .where(sql`${table.status} = 'running'`),
  ]
);

/** Which source issue became which track0 issue, so reruns skip them. */
export const importedIssue = pgTable(
  "imported_issue",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    source: importSource("source").notNull(),
    externalId: text("external_id").notNull(),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issue.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.source, table.externalId],
    }),
    index("imported_issue_issue_idx").on(table.issueId),
  ]
);

export const customFieldType = pgEnum("custom_field_type", [
  "text",
  "number",
  "select",
  "date",
  "checkbox",
  "url",
]);

/** One choice of a select field. */
export interface CustomFieldOption {
  color: string;
  id: string;
  name: string;
}

/**
 * A field admins add to issues, such as "Severity" or "Customer". With no
 * team it applies to every team's issues.
 */
export const customField = pgTable(
  "custom_field",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    teamId: uuid("team_id").references(() => team.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: customFieldType("type").notNull(),
    /** The choices of a select field; empty for other types. */
    options: jsonb("options")
      .$type<CustomFieldOption[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    position: integer("position").notNull(),
    ...timestamps,
  },
  (table) => [
    unique("custom_field_scope_name_unique")
      .on(table.workspaceId, table.teamId, table.name)
      .nullsNotDistinct(),
    index("custom_field_workspace_idx").on(table.workspaceId),
  ]
);

/**
 * An issue's value for a custom field: a string (text, URL, date as
 * YYYY-MM-DD, or a select option's id), a number or a boolean.
 */
export const issueFieldValue = pgTable(
  "issue_field_value",
  {
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issue.id, { onDelete: "cascade" }),
    fieldId: uuid("field_id")
      .notNull()
      .references(() => customField.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    value: jsonb("value").$type<string | number | boolean>().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.issueId, table.fieldId] }),
    index("issue_field_value_field_idx").on(table.fieldId),
  ]
);

/**
 * A URL that receives a signed POST for each issue and comment event in a
 * workspace. The secret signs deliveries, so it's kept readable.
 */
export const webhook = pgTable(
  "webhook",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    description: text("description"),
    secret: text("secret").notNull(),
    /** Event names to send, such as "issue.created"; empty means all. */
    events: text("events").array().default(sql`'{}'::text[]`).notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("webhook_workspace_idx").on(table.workspaceId)]
);

export const webhookDeliveryStatus = pgEnum("webhook_delivery_status", [
  "pending",
  "succeeded",
  "failed",
]);

/**
 * One POST to one webhook: the queue the delivery job works through, and
 * the log the settings page shows.
 */
export const webhookDelivery = pgTable(
  "webhook_delivery",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    webhookId: uuid("webhook_id")
      .notNull()
      .references(() => webhook.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: webhookDeliveryStatus("status").default("pending").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    /** When to try next; also a lease while a server is sending it. */
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    responseStatus: integer("response_status"),
    error: text("error"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("webhook_delivery_due_idx")
      .on(table.nextAttemptAt)
      .where(sql`${table.status} = 'pending'`),
    index("webhook_delivery_webhook_idx").on(table.webhookId, table.createdAt),
  ]
);

/**
 * An AI agent (or any bot) that works in one workspace. It's a user and a
 * workspace member, so it can be assigned issues, comment and get
 * notifications, but it has no password or login: it acts only through
 * API keys an admin creates for it.
 */
export const agent = pgTable(
  "agent",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    description: text("description"),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    /** Set when an admin removes it; its history stays attributed to it. */
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [index("agent_workspace_idx").on(table.workspaceId)]
);

/**
 * A key for the public API. It belongs to one workspace and acts as the
 * person who created it. Only a SHA-256 hash of the key is stored; the key
 * itself is shown once, when it's created.
 */
export const apiKey = pgTable(
  "api_key",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** The key's first characters (t0_ab12cd), to tell keys apart. */
    prefix: text("prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    unique("api_key_hash_unique").on(table.keyHash),
    index("api_key_workspace_idx").on(table.workspaceId),
  ]
);

/**
 * Who changed what in a workspace's settings and access: members, roles,
 * teams, keys, webhooks and so on. Append-only. Issue edits live in
 * issue_event instead. Names are copied in, so an entry still reads
 * right after the person or thing is gone.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Null for changes track0 makes itself. */
    actorId: text("actor_id").references(() => user.id, {
      onDelete: "set null",
    }),
    actorName: text("actor_name"),
    /** Set when the change came through an API key. */
    apiKeyId: uuid("api_key_id").references(() => apiKey.id, {
      onDelete: "set null",
    }),
    /** What happened, as area.verb: member.role_changed, team.created. */
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    targetName: text("target_name"),
    /** Details of the change, such as { from: "member", to: "admin" }. */
    data: jsonb("data")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    ip: text("ip"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("audit_log_workspace_idx").on(
      table.workspaceId,
      table.createdAt.desc(),
      table.id
    ),
  ]
);

export const trackerRelations = defineRelationsPart(
  {
    organization,
    user,
    team,
    workflowState,
    label,
    cycle,
    project,
    projectTeam,
    projectMilestone,
    issue,
    issueLabel,
    issueEvent,
    issueSubscriber,
    notification,
    comment,
  },
  (r) => ({
    team: {
      workspace: r.one.organization({
        from: r.team.workspaceId,
        to: r.organization.id,
      }),
      states: r.many.workflowState({
        from: r.team.id,
        to: r.workflowState.teamId,
      }),
      issues: r.many.issue({ from: r.team.id, to: r.issue.teamId }),
      cycles: r.many.cycle({ from: r.team.id, to: r.cycle.teamId }),
    },
    project: {
      lead: r.one.user({ from: r.project.leadId, to: r.user.id }),
      teams: r.many.team({
        from: r.project.id.through(r.projectTeam.projectId),
        to: r.team.id.through(r.projectTeam.teamId),
      }),
      milestones: r.many.projectMilestone({
        from: r.project.id,
        to: r.projectMilestone.projectId,
      }),
      issues: r.many.issue({ from: r.project.id, to: r.issue.projectId }),
    },
    projectMilestone: {
      project: r.one.project({
        from: r.projectMilestone.projectId,
        to: r.project.id,
      }),
    },
    cycle: {
      team: r.one.team({ from: r.cycle.teamId, to: r.team.id }),
      issues: r.many.issue({ from: r.cycle.id, to: r.issue.cycleId }),
    },
    workflowState: {
      team: r.one.team({ from: r.workflowState.teamId, to: r.team.id }),
    },
    issue: {
      team: r.one.team({ from: r.issue.teamId, to: r.team.id }),
      state: r.one.workflowState({
        from: r.issue.stateId,
        to: r.workflowState.id,
      }),
      cycle: r.one.cycle({ from: r.issue.cycleId, to: r.cycle.id }),
      project: r.one.project({ from: r.issue.projectId, to: r.project.id }),
      milestone: r.one.projectMilestone({
        from: r.issue.milestoneId,
        to: r.projectMilestone.id,
      }),
      assignee: r.one.user({ from: r.issue.assigneeId, to: r.user.id }),
      creator: r.one.user({ from: r.issue.creatorId, to: r.user.id }),
      parent: r.one.issue({
        from: r.issue.parentId,
        to: r.issue.id,
        alias: "parent",
      }),
      children: r.many.issue({
        from: r.issue.id,
        to: r.issue.parentId,
        alias: "parent",
      }),
      labels: r.many.label({
        from: r.issue.id.through(r.issueLabel.issueId),
        to: r.label.id.through(r.issueLabel.labelId),
      }),
      events: r.many.issueEvent({
        from: r.issue.id,
        to: r.issueEvent.issueId,
      }),
      comments: r.many.comment({ from: r.issue.id, to: r.comment.issueId }),
    },
    comment: {
      issue: r.one.issue({ from: r.comment.issueId, to: r.issue.id }),
      author: r.one.user({ from: r.comment.authorId, to: r.user.id }),
    },
    issueEvent: {
      issue: r.one.issue({ from: r.issueEvent.issueId, to: r.issue.id }),
      actor: r.one.user({ from: r.issueEvent.actorId, to: r.user.id }),
    },
  })
);

/** What starts an automation. */
export const automationTrigger = pgEnum("automation_trigger", [
  "issue_created",
  "status_changed",
  "priority_changed",
  "label_added",
  "assignee_changed",
  "commented",
  "stale",
]);

/** Narrows a trigger: which status, priority, label, or how many days. */
export interface AutomationTriggerConfig {
  /** assignee_changed: to nobody, or to anyone. */
  assignee?: "none" | "anyone";
  /** status_changed: into a state of this category. */
  category?: StateCategoryValue;
  /** stale: no change to the issue for this many days. */
  days?: number;
  /** label_added: this label. */
  labelId?: string;
  /** priority_changed: to this priority. */
  priority?: number;
}

export type AutomationAction =
  | { category: StateCategoryValue; type: "set_status" }
  | { stateId: string; type: "set_status" }
  | { priority: number; type: "set_priority" }
  | { type: "assign"; userId: string | null }
  | { type: "assign_creator" }
  | { labelId: string; type: "add_label" }
  | { labelId: string; type: "remove_label" }
  | { body: string; type: "comment" }
  | { type: "archive" };

type StateCategoryValue = (typeof stateCategory.enumValues)[number];

/**
 * A rule: when something happens to an issue (or it sits unchanged for
 * days), and it matches an optional TQL query, do these things. Changes
 * an automation makes never start another automation.
 */
export const automation = pgTable(
  "automation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Only this team's issues; null for every team. */
    teamId: uuid("team_id").references(() => team.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    trigger: automationTrigger("trigger").notNull(),
    triggerConfig: jsonb("trigger_config")
      .$type<AutomationTriggerConfig>()
      .default({})
      .notNull(),
    /** A TQL query the issue must match, such as `label:bug -assignee:none`. */
    condition: text("condition"),
    actions: jsonb("actions").$type<AutomationAction[]>().notNull(),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    runCount: integer("run_count").default(0).notNull(),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index("automation_workspace_idx").on(table.workspaceId),
    check(
      "automation_name_length",
      sql`length(${table.name}) BETWEEN 1 AND 100`
    ),
  ]
);

/** Each time an automation acted on an issue, and how it went. */
export const automationRun = pgTable(
  "automation_run",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automation.id, { onDelete: "cascade" }),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issue.id, { onDelete: "cascade" }),
    /** The event that started it; null for stale runs. */
    eventId: uuid("event_id"),
    ok: boolean("ok").notNull(),
    /** What it did, or why it failed. */
    message: text("message").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("automation_run_rule_idx").on(table.automationId, table.createdAt),
    index("automation_run_issue_idx").on(
      table.automationId,
      table.issueId,
      table.createdAt
    ),
  ]
);

/**
 * An uploaded image or video. The file lives in object storage (any S3
 * API: Cloudflare R2, AWS S3, RustFS) under storageKey; descriptions and
 * comments link to it as /api/attachments/<id>/<filename>, and track0
 * checks who may see it before handing out a short-lived storage URL.
 * issueId is empty until a saved description or comment links to it, and
 * until then only its uploader can see it.
 */
export const attachment = pgTable(
  "attachment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    issueId: uuid("issue_id").references(() => issue.id, {
      onDelete: "set null",
    }),
    uploaderId: text("uploader_id").references(() => user.id, {
      onDelete: "set null",
    }),
    storageKey: text("storage_key").notNull().unique(),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    /** Bytes; the size the browser announced until the upload is confirmed. */
    size: bigint("size", { mode: "number" }).notNull(),
    /**
     * "pending" until the uploaded file is checked, then "ready";
     * "deleting" while the cleanup job removes it.
     */
    status: text("status").notNull().default("pending"),
    /**
     * When the cleanup job first saw that no description or comment on
     * its issue links to it any more; cleared if a link comes back.
     */
    unreferencedSince: timestamp("unreferenced_since", {
      withTimezone: true,
    }),
    ...timestamps,
  },
  (table) => [
    index("attachment_issue_idx").on(table.issueId),
    index("attachment_workspace_status_idx").on(
      table.workspaceId,
      table.status
    ),
  ]
);

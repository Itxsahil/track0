-- The tables (and columns) zero-cache replicates into the browser for
-- instant lists and boards. zero-cache reads this publication through
-- logical replication; it only does so when Postgres runs with
-- wal_level=logical, but creating the publication works on any setup.
--
-- Column lists keep everything else out of the replica: sign-in data,
-- secrets and the full-text search column never leave Postgres. To sync a
-- new column or table, add it here in a new migration (ALTER PUBLICATION),
-- and to the Zero schema in packages/zero.
CREATE PUBLICATION "track0_zero" FOR TABLE
  "member" ("id", "organization_id", "user_id", "role"),
  "team" (
    "id", "workspace_id", "key", "name", "private", "triage_enabled",
    "cycles_enabled", "sla_hours", "created_at", "updated_at"
  ),
  "team_member" ("team_id", "user_id", "workspace_id", "created_at"),
  "workflow_state" (
    "id", "workspace_id", "team_id", "name", "category", "color", "position",
    "created_at", "updated_at"
  ),
  "label" (
    "id", "workspace_id", "team_id", "name", "color", "created_at",
    "updated_at"
  ),
  "issue" (
    "id", "workspace_id", "team_id", "number", "title", "description",
    "state_id", "priority", "assignee_id", "creator_id", "parent_id",
    "cycle_id", "project_id", "milestone_id", "sort_order", "estimate",
    "due_date", "started_at", "completed_at", "canceled_at", "archived_at",
    "in_triage", "snoozed_until", "sla_started_at", "sla_due_at",
    "sla_warned_at", "sla_breached_at", "created_at", "updated_at"
  ),
  "issue_label" ("issue_id", "label_id"),
  "issue_relation" (
    "id", "workspace_id", "issue_id", "related_issue_id", "type",
    "creator_id", "created_at"
  );

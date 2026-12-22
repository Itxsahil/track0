ALTER TABLE "issue" ADD COLUMN "in_triage" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "issue" ADD COLUMN "snoozed_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "issue" ADD COLUMN "sla_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "issue" ADD COLUMN "sla_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "issue" ADD COLUMN "sla_warned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "issue" ADD COLUMN "sla_breached_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "team" ADD COLUMN "triage_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team" ADD COLUMN "sla_hours" jsonb DEFAULT '{}' NOT NULL;--> statement-breakpoint
CREATE INDEX "issue_triage_idx" ON "issue" ("team_id") WHERE "in_triage";--> statement-breakpoint
CREATE INDEX "issue_sla_due_idx" ON "issue" ("sla_due_at") WHERE "sla_breached_at" is null;
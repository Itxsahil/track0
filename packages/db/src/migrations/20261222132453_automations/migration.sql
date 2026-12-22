CREATE TYPE "automation_trigger" AS ENUM('issue_created', 'status_changed', 'priority_changed', 'label_added', 'assignee_changed', 'commented', 'stale');--> statement-breakpoint
CREATE TABLE "automation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"workspace_id" text NOT NULL,
	"team_id" uuid,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"trigger" "automation_trigger" NOT NULL,
	"trigger_config" jsonb DEFAULT '{}' NOT NULL,
	"condition" text,
	"actions" jsonb NOT NULL,
	"created_by_id" text,
	"run_count" integer DEFAULT 0 NOT NULL,
	"last_run_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_name_length" CHECK (length("name") BETWEEN 1 AND 100)
);
--> statement-breakpoint
CREATE TABLE "automation_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"workspace_id" text NOT NULL,
	"automation_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"event_id" uuid,
	"ok" boolean NOT NULL,
	"message" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "comment" ADD COLUMN "automation_id" uuid;--> statement-breakpoint
ALTER TABLE "issue_event" ADD COLUMN "automation_checked_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "automation_workspace_idx" ON "automation" ("workspace_id");--> statement-breakpoint
CREATE INDEX "automation_run_rule_idx" ON "automation_run" ("automation_id","created_at");--> statement-breakpoint
CREATE INDEX "automation_run_issue_idx" ON "automation_run" ("automation_id","issue_id","created_at");--> statement-breakpoint
CREATE INDEX "issue_event_automation_pending_idx" ON "issue_event" ("created_at") WHERE "automation_checked_at" is null;--> statement-breakpoint
ALTER TABLE "automation" ADD CONSTRAINT "automation_workspace_id_organization_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "automation" ADD CONSTRAINT "automation_team_id_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "team"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "automation" ADD CONSTRAINT "automation_created_by_id_user_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "automation_run" ADD CONSTRAINT "automation_run_workspace_id_organization_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "automation_run" ADD CONSTRAINT "automation_run_automation_id_automation_id_fkey" FOREIGN KEY ("automation_id") REFERENCES "automation"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "automation_run" ADD CONSTRAINT "automation_run_issue_id_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issue"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "comment" ADD CONSTRAINT "comment_automation_id_automation_id_fkey" FOREIGN KEY ("automation_id") REFERENCES "automation"("id") ON DELETE SET NULL;--> statement-breakpoint
-- Events from before automations existed have nothing to start.
UPDATE "issue_event" SET "automation_checked_at" = now() WHERE "automation_checked_at" IS NULL;

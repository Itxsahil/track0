CREATE TABLE "cycle" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"workspace_id" text NOT NULL,
	"team_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"name" text,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"rolled_over_count" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cycle_team_number_unique" UNIQUE("team_id","number"),
	CONSTRAINT "cycle_ends_after_start" CHECK ("ends_at" > "starts_at")
);
--> statement-breakpoint
ALTER TABLE "issue" ADD COLUMN "cycle_id" uuid;--> statement-breakpoint
ALTER TABLE "team" ADD COLUMN "cycles_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team" ADD COLUMN "cycle_duration_weeks" smallint DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "team" ADD COLUMN "upcoming_cycle_count" smallint DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "team" ADD COLUMN "cycle_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "cycle_team_starts_idx" ON "cycle" ("team_id","starts_at");--> statement-breakpoint
CREATE INDEX "cycle_open_ends_idx" ON "cycle" ("ends_at") WHERE "completed_at" is null;--> statement-breakpoint
CREATE INDEX "issue_cycle_idx" ON "issue" ("cycle_id");--> statement-breakpoint
ALTER TABLE "cycle" ADD CONSTRAINT "cycle_workspace_id_organization_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "cycle" ADD CONSTRAINT "cycle_team_id_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "team"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "issue" ADD CONSTRAINT "issue_cycle_id_cycle_id_fkey" FOREIGN KEY ("cycle_id") REFERENCES "cycle"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "team" ADD CONSTRAINT "team_cycle_duration_range" CHECK ("cycle_duration_weeks" BETWEEN 1 AND 8);--> statement-breakpoint
ALTER TABLE "team" ADD CONSTRAINT "team_upcoming_cycle_range" CHECK ("upcoming_cycle_count" BETWEEN 0 AND 6);
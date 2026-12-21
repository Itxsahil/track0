CREATE TYPE "import_source" AS ENUM('linear', 'jira');--> statement-breakpoint
CREATE TYPE "import_status" AS ENUM('running', 'completed', 'failed');--> statement-breakpoint
CREATE TABLE "import_job" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"workspace_id" text NOT NULL,
	"team_id" uuid NOT NULL,
	"source" "import_source" NOT NULL,
	"source_name" text NOT NULL,
	"status" "import_status" DEFAULT 'running'::"import_status" NOT NULL,
	"created_by_id" text,
	"imported_count" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"error" text,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "imported_issue" (
	"workspace_id" text,
	"source" "import_source",
	"external_id" text,
	"issue_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "imported_issue_pkey" PRIMARY KEY("workspace_id","source","external_id")
);
--> statement-breakpoint
CREATE INDEX "import_job_workspace_idx" ON "import_job" ("workspace_id");--> statement-breakpoint
CREATE INDEX "imported_issue_issue_idx" ON "imported_issue" ("issue_id");--> statement-breakpoint
ALTER TABLE "import_job" ADD CONSTRAINT "import_job_workspace_id_organization_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "import_job" ADD CONSTRAINT "import_job_team_id_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "team"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "import_job" ADD CONSTRAINT "import_job_created_by_id_user_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "imported_issue" ADD CONSTRAINT "imported_issue_workspace_id_organization_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "imported_issue" ADD CONSTRAINT "imported_issue_issue_id_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issue"("id") ON DELETE CASCADE;
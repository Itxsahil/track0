CREATE TYPE "pull_request_state" AS ENUM('open', 'draft', 'closed', 'merged');--> statement-breakpoint
CREATE TABLE "github_installation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"workspace_id" text NOT NULL,
	"installation_id" bigint NOT NULL CONSTRAINT "github_installation_installation_unique" UNIQUE,
	"account_login" text NOT NULL,
	"connected_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "issue_pull_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"workspace_id" text NOT NULL,
	"issue_id" uuid NOT NULL,
	"repository" text NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"branch" text NOT NULL,
	"author_login" text,
	"state" "pull_request_state" NOT NULL,
	"merged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_pull_request_unique" UNIQUE("issue_id","repository","number")
);
--> statement-breakpoint
CREATE INDEX "github_installation_workspace_idx" ON "github_installation" ("workspace_id");--> statement-breakpoint
CREATE INDEX "issue_pull_request_pr_idx" ON "issue_pull_request" ("repository","number");--> statement-breakpoint
ALTER TABLE "github_installation" ADD CONSTRAINT "github_installation_workspace_id_organization_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "github_installation" ADD CONSTRAINT "github_installation_connected_by_id_user_id_fkey" FOREIGN KEY ("connected_by_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "issue_pull_request" ADD CONSTRAINT "issue_pull_request_workspace_id_organization_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "issue_pull_request" ADD CONSTRAINT "issue_pull_request_issue_id_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issue"("id") ON DELETE CASCADE;
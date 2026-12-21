CREATE TYPE "email_digest" AS ENUM('off', 'hourly', 'daily');--> statement-breakpoint
CREATE TABLE "issue_subscriber" (
	"issue_id" uuid,
	"user_id" text,
	"subscribed" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_subscriber_pkey" PRIMARY KEY("issue_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "notification" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"issue_id" uuid NOT NULL,
	"event_id" uuid,
	"actor_id" text,
	"type" text NOT NULL,
	"data" jsonb DEFAULT '{}' NOT NULL,
	"read_at" timestamp with time zone,
	"emailed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_user_event_unique" UNIQUE("user_id","event_id")
);
--> statement-breakpoint
CREATE TABLE "notification_setting" (
	"user_id" text PRIMARY KEY,
	"email_digest" "email_digest" DEFAULT 'daily'::"email_digest" NOT NULL,
	"last_digest_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "issue_event" ADD COLUMN "processed_at" timestamp with time zone;--> statement-breakpoint
-- Events from before notifications existed must not fill inboxes on upgrade.
UPDATE "issue_event" SET "processed_at" = now();--> statement-breakpoint
CREATE INDEX "issue_event_unprocessed_idx" ON "issue_event" ("created_at") WHERE "processed_at" is null;--> statement-breakpoint
CREATE INDEX "issue_subscriber_user_idx" ON "issue_subscriber" ("user_id");--> statement-breakpoint
CREATE INDEX "notification_inbox_idx" ON "notification" ("user_id","workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "notification_digest_idx" ON "notification" ("user_id","created_at") WHERE "read_at" is null and "emailed_at" is null;--> statement-breakpoint
ALTER TABLE "issue_subscriber" ADD CONSTRAINT "issue_subscriber_issue_id_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issue"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "issue_subscriber" ADD CONSTRAINT "issue_subscriber_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_workspace_id_organization_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_issue_id_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issue"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_event_id_issue_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "issue_event"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_actor_id_user_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "notification_setting" ADD CONSTRAINT "notification_setting_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;
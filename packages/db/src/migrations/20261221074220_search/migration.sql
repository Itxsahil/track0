-- Trigram matching for typo-tolerant title search. pg_trgm is a trusted
-- extension, so the database owner can create it without superuser.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
ALTER TABLE "comment" ADD COLUMN "search_vector" tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(body, ''))) STORED;--> statement-breakpoint
ALTER TABLE "issue" ADD COLUMN "search_vector" tsvector GENERATED ALWAYS AS (setweight(to_tsvector('simple', coalesce(title, '')), 'A') || setweight(to_tsvector('simple', coalesce(description, '')), 'B')) STORED;--> statement-breakpoint
CREATE INDEX "comment_search_idx" ON "comment" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "issue_search_idx" ON "issue" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "issue_title_trgm_idx" ON "issue" USING gin ("title" gin_trgm_ops);
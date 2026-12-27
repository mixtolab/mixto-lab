ALTER TABLE "dataset" ADD COLUMN "cache_stale_seconds" integer;--> statement-breakpoint
ALTER TABLE "query_job" ADD COLUMN "refresh_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "query_job_refresh_pending_idx" ON "query_job" USING btree ("workspace_id","refresh_key") WHERE "query_job"."refresh_key" is not null and "query_job"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "query_job_refresh_idx" ON "query_job" USING btree ("workspace_id","refresh_key","finished_at") WHERE "query_job"."refresh_key" is not null;--> statement-breakpoint
ALTER TABLE "dataset" ADD CONSTRAINT "dataset_cache_stale_check" CHECK ("dataset"."cache_stale_seconds" is null or "dataset"."cache_stale_seconds" between 1 and 604800);
CREATE TABLE "cache_entry" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "cache_entry_expires_idx" ON "cache_entry" USING btree ("expires_at") WHERE "cache_entry"."expires_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "job_installation_kind_idx" ON "job" USING btree ("kind") WHERE "job"."workspace_id" is null;--> statement-breakpoint
CREATE INDEX "job_run_running_idx" ON "job_run" USING btree ("started_at") WHERE "job_run"."status" = 'running';--> statement-breakpoint
CREATE UNIQUE INDEX "job_run_one_open_idx" ON "job_run" USING btree ("job_id") WHERE "job_run"."status" = 'running';
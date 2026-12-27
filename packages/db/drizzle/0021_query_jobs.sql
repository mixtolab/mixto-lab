CREATE TABLE "query_job" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"origin" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"request" text,
	"request_version" integer NOT NULL,
	"run_after" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_until" timestamp with time zone,
	"slot_id" uuid,
	"ticket" jsonb,
	"cancel_requested_at" timestamp with time zone,
	"deadline_at" timestamp with time zone,
	"result_key" text,
	"error" jsonb,
	"expires_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "query_job_origin_check" CHECK ("query_job"."origin" in ('editor', 'page', 'agent', 'prewarm')),
	CONSTRAINT "query_job_status_check" CHECK ("query_job"."status" in ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
	CONSTRAINT "query_job_request_version_check" CHECK ("query_job"."request_version" >= 1),
	CONSTRAINT "query_job_closed_check" CHECK ("query_job"."status" in ('queued', 'running') or ("query_job"."request" is null and "query_job"."finished_at" is not null)),
	CONSTRAINT "query_job_result_check" CHECK ("query_job"."result_key" is null or "query_job"."status" = 'succeeded')
);
--> statement-breakpoint
CREATE TABLE "query_slot" (
	"id" uuid PRIMARY KEY NOT NULL,
	"connection_id" uuid NOT NULL,
	"state" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "query_slot_state_check" CHECK ("query_slot"."state" in ('waiting', 'running'))
);
--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "query_max_rows" integer;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "query_timeout_seconds" integer;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "query_max_result_mb" integer;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "query_max_read_gb" integer;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "query_max_concurrent" integer;--> statement-breakpoint
ALTER TABLE "query_job" ADD CONSTRAINT "query_job_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_job" ADD CONSTRAINT "query_job_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_job" ADD CONSTRAINT "query_job_connection_id_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_slot" ADD CONSTRAINT "query_slot_connection_id_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "query_job_claim_idx" ON "query_job" USING btree ("run_after") WHERE "query_job"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "query_job_user_created_idx" ON "query_job" USING btree ("workspace_id","user_id","created_at");--> statement-breakpoint
CREATE INDEX "query_job_expires_idx" ON "query_job" USING btree ("expires_at") WHERE "query_job"."expires_at" is not null;--> statement-breakpoint
CREATE INDEX "query_slot_connection_idx" ON "query_slot" USING btree ("connection_id","state","id");--> statement-breakpoint
CREATE INDEX "query_slot_expires_idx" ON "query_slot" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_query_limits_check" CHECK (coalesce("connection"."query_max_rows", 1) >= 1 and coalesce("connection"."query_timeout_seconds", 1) >= 1 and coalesce("connection"."query_max_result_mb", 1) >= 1 and coalesce("connection"."query_max_read_gb", 1) >= 1 and coalesce("connection"."query_max_concurrent", 1) >= 1);
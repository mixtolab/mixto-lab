CREATE TABLE "query_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid,
	"origin" text NOT NULL,
	"connection_id" uuid,
	"dataset_id" uuid,
	"dataset_version" integer,
	"params_hash" text,
	"status" text NOT NULL,
	"from_cache" boolean DEFAULT false NOT NULL,
	"duration_ms" integer NOT NULL,
	"row_count" integer,
	"truncated_by" text,
	"result_bytes" integer,
	"bytes_read" bigint,
	"error_code" text,
	"error_class" text,
	"error" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "query_run_origin_check" CHECK ("query_run"."origin" in ('editor', 'page', 'agent', 'prewarm')),
	CONSTRAINT "query_run_status_check" CHECK ("query_run"."status" in ('succeeded', 'failed', 'cancelled')),
	CONSTRAINT "query_run_truncated_by_check" CHECK ("query_run"."truncated_by" is null or "query_run"."truncated_by" in ('rows', 'result_size')),
	CONSTRAINT "query_run_dataset_check" CHECK ("query_run"."dataset_version" is null or "query_run"."dataset_version" >= 1),
	CONSTRAINT "query_run_failed_check" CHECK (("query_run"."status" = 'failed') = ("query_run"."error_code" is not null)),
	CONSTRAINT "query_run_counts_check" CHECK ("query_run"."duration_ms" >= 0 and coalesce("query_run"."row_count", 0) >= 0 and coalesce("query_run"."result_bytes", 0) >= 0 and coalesce("query_run"."bytes_read", 0) >= 0)
);
--> statement-breakpoint
ALTER TABLE "query_run" ADD CONSTRAINT "query_run_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_run" ADD CONSTRAINT "query_run_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_run" ADD CONSTRAINT "query_run_connection_id_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connection"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_run" ADD CONSTRAINT "query_run_dataset_id_dataset_id_fk" FOREIGN KEY ("dataset_id") REFERENCES "public"."dataset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "query_run_workspace_created_idx" ON "query_run" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "query_run_dataset_created_idx" ON "query_run" USING btree ("dataset_id","created_at") WHERE "query_run"."dataset_id" is not null;
CREATE TABLE "dataset_copy" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"dataset_id" uuid,
	"dataset_version" integer NOT NULL,
	"fingerprint" text NOT NULL,
	"columns" jsonb NOT NULL,
	"position_column" text NOT NULL,
	"row_count" bigint NOT NULL,
	"bytes" bigint NOT NULL,
	"read_at" timestamp with time zone NOT NULL,
	"retired_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_copy_dataset_id_unique" UNIQUE("dataset_id","id"),
	CONSTRAINT "dataset_copy_version_check" CHECK ("dataset_copy"."dataset_version" >= 1),
	CONSTRAINT "dataset_copy_counts_check" CHECK ("dataset_copy"."row_count" >= 0 and "dataset_copy"."bytes" >= 0),
	CONSTRAINT "dataset_copy_fingerprint_check" CHECK (char_length("dataset_copy"."fingerprint") between 1 and 200),
	CONSTRAINT "dataset_copy_position_check" CHECK (octet_length("dataset_copy"."position_column") between 1 and 63),
	CONSTRAINT "dataset_copy_columns_check" CHECK (coalesce(jsonb_typeof("dataset_copy"."columns") = 'object' and jsonb_typeof("dataset_copy"."columns" -> 'schemaVersion') = 'number', false))
);
--> statement-breakpoint
CREATE TABLE "dataset_saved" (
	"dataset_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"enabled" boolean NOT NULL,
	"max_rows" bigint,
	"max_bytes" bigint,
	"expected_seconds" bigint,
	"fallback" text NOT NULL,
	"copy_id" uuid,
	"load_id" uuid,
	"load_started_at" timestamp with time zone,
	"load_expires_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"error" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_saved_limits_check" CHECK (("dataset_saved"."max_rows" is null or "dataset_saved"."max_rows" >= 1) and ("dataset_saved"."max_bytes" is null or "dataset_saved"."max_bytes" >= 1)),
	CONSTRAINT "dataset_saved_expected_check" CHECK ("dataset_saved"."expected_seconds" is null or "dataset_saved"."expected_seconds" >= 1),
	CONSTRAINT "dataset_saved_fallback_check" CHECK ("dataset_saved"."fallback" in ('source', 'unavailable')),
	CONSTRAINT "dataset_saved_load_check" CHECK (("dataset_saved"."load_id" is null) = ("dataset_saved"."load_started_at" is null) and ("dataset_saved"."load_id" is null) = ("dataset_saved"."load_expires_at" is null)),
	CONSTRAINT "dataset_saved_failed_check" CHECK (("dataset_saved"."failed_at" is null) = ("dataset_saved"."error" is null)),
	CONSTRAINT "dataset_saved_copy_check" CHECK ("dataset_saved"."enabled" or "dataset_saved"."copy_id" is null)
);
--> statement-breakpoint
ALTER TABLE "query_run" DROP CONSTRAINT "query_run_origin_check";--> statement-breakpoint
ALTER TABLE "dataset_copy" ADD CONSTRAINT "dataset_copy_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_copy" ADD CONSTRAINT "dataset_copy_dataset_id_dataset_id_fk" FOREIGN KEY ("dataset_id") REFERENCES "public"."dataset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_copy" ADD CONSTRAINT "dataset_copy_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_saved" ADD CONSTRAINT "dataset_saved_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_saved" ADD CONSTRAINT "dataset_saved_dataset_fk" FOREIGN KEY ("workspace_id","dataset_id") REFERENCES "public"."dataset"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_saved" ADD CONSTRAINT "dataset_saved_copy_fk" FOREIGN KEY ("dataset_id","copy_id") REFERENCES "public"."dataset_copy"("dataset_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dataset_copy_workspace_idx" ON "dataset_copy" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "dataset_saved_copy_idx" ON "dataset_saved" USING btree ("copy_id") WHERE "dataset_saved"."copy_id" is not null;--> statement-breakpoint
ALTER TABLE "query_run" ADD CONSTRAINT "query_run_origin_check" CHECK ("query_run"."origin" in ('editor', 'page', 'agent', 'prewarm', 'refresh'));
CREATE TABLE "materialization" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"table_name" text NOT NULL,
	"status" text NOT NULL,
	"columns" jsonb,
	"row_count" bigint,
	"source_fingerprint" text,
	"refreshed_at" timestamp with time zone,
	"load_id" uuid,
	"load_started_at" timestamp with time zone,
	"error" jsonb,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "materialization_status_check" CHECK ("materialization"."status" in ('loading', 'ready', 'failed')),
	CONSTRAINT "materialization_table_name_check" CHECK (octet_length("materialization"."table_name") between 1 and 63),
	CONSTRAINT "materialization_loaded_check" CHECK (("materialization"."refreshed_at" is null) = ("materialization"."columns" is null) and ("materialization"."refreshed_at" is null) = ("materialization"."row_count" is null)),
	CONSTRAINT "materialization_columns_check" CHECK ("materialization"."columns" is null or coalesce(jsonb_typeof("materialization"."columns") = 'object' and jsonb_typeof("materialization"."columns" -> 'schemaVersion') = 'number', false)),
	CONSTRAINT "materialization_row_count_check" CHECK (coalesce("materialization"."row_count", 0) >= 0),
	CONSTRAINT "materialization_fingerprint_check" CHECK ("materialization"."source_fingerprint" is null or char_length("materialization"."source_fingerprint") between 1 and 200),
	CONSTRAINT "materialization_load_check" CHECK (("materialization"."load_id" is null) = ("materialization"."load_started_at" is null) and ("materialization"."status" <> 'loading' or "materialization"."load_id" is not null)),
	CONSTRAINT "materialization_failed_check" CHECK (("materialization"."status" = 'failed') = ("materialization"."error" is not null))
);
--> statement-breakpoint
ALTER TABLE "materialization" ADD CONSTRAINT "materialization_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "materialization" ADD CONSTRAINT "materialization_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "materialization" ADD CONSTRAINT "materialization_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connection"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "materialization_workspace_table_idx" ON "materialization" USING btree ("workspace_id","table_name");--> statement-breakpoint
CREATE INDEX "materialization_connection_idx" ON "materialization" USING btree ("workspace_id","connection_id");
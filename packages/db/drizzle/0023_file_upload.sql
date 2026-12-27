CREATE TABLE "file_upload" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"part_size" integer NOT NULL,
	"part_count" integer NOT NULL,
	"status" text NOT NULL,
	"sha256" text,
	"load" jsonb,
	"table_name" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_upload_status_check" CHECK ("file_upload"."status" in ('uploading', 'stored')),
	CONSTRAINT "file_upload_name_check" CHECK (char_length("file_upload"."file_name") between 1 and 255),
	CONSTRAINT "file_upload_size_check" CHECK ("file_upload"."size_bytes" > 0 and "file_upload"."part_size" > 0 and "file_upload"."part_count" between 1 and 10000),
	CONSTRAINT "file_upload_stored_check" CHECK (("file_upload"."status" = 'stored') = ("file_upload"."sha256" is not null) and ("file_upload"."sha256" is null or "file_upload"."sha256" ~ '^[0-9a-f]{64}$')),
	CONSTRAINT "file_upload_load_check" CHECK (("file_upload"."load" is null) = ("file_upload"."table_name" is null) and ("file_upload"."load" is null or "file_upload"."status" = 'stored') and ("file_upload"."load" is null or coalesce(jsonb_typeof("file_upload"."load") = 'object' and jsonb_typeof("file_upload"."load" -> 'schemaVersion') = 'number', false)))
);
--> statement-breakpoint
ALTER TABLE "file_upload" ADD CONSTRAINT "file_upload_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_upload" ADD CONSTRAINT "file_upload_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_upload" ADD CONSTRAINT "file_upload_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connection"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "file_upload_connection_idx" ON "file_upload" USING btree ("workspace_id","connection_id");--> statement-breakpoint
CREATE INDEX "file_upload_table_idx" ON "file_upload" USING btree ("workspace_id","table_name");
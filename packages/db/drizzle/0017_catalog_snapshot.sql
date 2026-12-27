CREATE TABLE "catalog_snapshot" (
	"connection_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"content" jsonb NOT NULL,
	"resource_count" integer NOT NULL,
	"truncated" boolean NOT NULL,
	"connector_id" text NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_by" uuid,
	CONSTRAINT "catalog_snapshot_count_check" CHECK ("catalog_snapshot"."resource_count" >= 0),
	CONSTRAINT "catalog_snapshot_content_check" CHECK (coalesce(jsonb_typeof("catalog_snapshot"."content") = 'object' and jsonb_typeof("catalog_snapshot"."content" -> 'schemaVersion') = 'number', false))
);
--> statement-breakpoint
ALTER TABLE "catalog_snapshot" ADD CONSTRAINT "catalog_snapshot_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_snapshot" ADD CONSTRAINT "catalog_snapshot_read_by_user_id_fk" FOREIGN KEY ("read_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_snapshot" ADD CONSTRAINT "catalog_snapshot_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connection"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
CREATE TABLE "comparison_rule" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"schema_version" integer NOT NULL,
	"document" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comparison_rule_workspace_name_unique" UNIQUE("workspace_id","name"),
	CONSTRAINT "comparison_rule_name_check" CHECK ("comparison_rule"."name" ~ '^[a-z][a-z0-9_]{0,39}$'),
	CONSTRAINT "comparison_rule_revision_check" CHECK ("comparison_rule"."revision" >= 1),
	CONSTRAINT "comparison_rule_document_check" CHECK (coalesce(jsonb_typeof("comparison_rule"."document") = 'object' and "comparison_rule"."document" -> 'schemaVersion' = to_jsonb("comparison_rule"."schema_version"), false))
);
--> statement-breakpoint
ALTER TABLE "comparison_rule" ADD CONSTRAINT "comparison_rule_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comparison_rule" ADD CONSTRAINT "comparison_rule_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
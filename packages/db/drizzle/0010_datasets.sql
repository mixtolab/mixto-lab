CREATE TABLE "dataset" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"folder" text,
	"published_version_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "dataset_name_check" CHECK (char_length("dataset"."name") between 1 and 120),
	CONSTRAINT "dataset_description_check" CHECK ("dataset"."description" is null or char_length("dataset"."description") <= 1000),
	CONSTRAINT "dataset_folder_check" CHECK ("dataset"."folder" is null or char_length("dataset"."folder") between 1 and 300)
);
--> statement-breakpoint
CREATE TABLE "dataset_draft" (
	"workspace_id" uuid NOT NULL,
	"dataset_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"base_version_id" uuid,
	"query_text" text NOT NULL,
	"definition" jsonb NOT NULL,
	"revision" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_draft_dataset_id_user_id_pk" PRIMARY KEY("dataset_id","user_id"),
	CONSTRAINT "dataset_draft_revision_check" CHECK ("dataset_draft"."revision" >= 1),
	CONSTRAINT "dataset_draft_query_check" CHECK (char_length("dataset_draft"."query_text") <= 100000),
	CONSTRAINT "dataset_draft_definition_check" CHECK (coalesce(jsonb_typeof("dataset_draft"."definition") = 'object' and jsonb_typeof("dataset_draft"."definition" -> 'schemaVersion') = 'number', false))
);
--> statement-breakpoint
CREATE TABLE "dataset_version" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"dataset_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"query_text" text NOT NULL,
	"definition" jsonb NOT NULL,
	"connector_id" text,
	"connector_version" text,
	"author_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_version_number_unique" UNIQUE("dataset_id","number"),
	CONSTRAINT "dataset_version_dataset_id_unique" UNIQUE("dataset_id","id"),
	CONSTRAINT "dataset_version_number_check" CHECK ("dataset_version"."number" >= 1),
	CONSTRAINT "dataset_version_query_check" CHECK (char_length("dataset_version"."query_text") between 1 and 100000),
	CONSTRAINT "dataset_version_definition_check" CHECK (coalesce(jsonb_typeof("dataset_version"."definition") = 'object' and jsonb_typeof("dataset_version"."definition" -> 'schemaVersion') = 'number', false)),
	CONSTRAINT "dataset_version_note_check" CHECK ("dataset_version"."note" is null or char_length("dataset_version"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "dataset" ADD CONSTRAINT "dataset_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset" ADD CONSTRAINT "dataset_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset" ADD CONSTRAINT "dataset_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connection"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset" ADD CONSTRAINT "dataset_published_version_fk" FOREIGN KEY ("id","published_version_id") REFERENCES "public"."dataset_version"("dataset_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_draft" ADD CONSTRAINT "dataset_draft_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_draft" ADD CONSTRAINT "dataset_draft_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_draft" ADD CONSTRAINT "dataset_draft_dataset_fk" FOREIGN KEY ("workspace_id","dataset_id") REFERENCES "public"."dataset"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_draft" ADD CONSTRAINT "dataset_draft_base_version_fk" FOREIGN KEY ("dataset_id","base_version_id") REFERENCES "public"."dataset_version"("dataset_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_version" ADD CONSTRAINT "dataset_version_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_version" ADD CONSTRAINT "dataset_version_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_version" ADD CONSTRAINT "dataset_version_dataset_fk" FOREIGN KEY ("workspace_id","dataset_id") REFERENCES "public"."dataset"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dataset_workspace_folder_name_idx" ON "dataset" USING btree ("workspace_id",coalesce(lower("folder"), ''),lower("name"));--> statement-breakpoint
CREATE INDEX "dataset_connection_idx" ON "dataset" USING btree ("connection_id");--> statement-breakpoint
-- Una versión guardada no cambia nunca. Se rechaza todo UPDATE y todo DELETE directo. Solo se
-- permite lo que llega desde el disparador de una clave foránea (pg_trigger_depth() mayor que 1,
-- igual que en audit_log, migraciones 0001 y 0003):
-- - el borrado en cascada al eliminar su dataset o su espacio;
-- - dejar author_id en NULL al borrar a la persona que la guardó, sin cambiar ninguna otra
--   columna. Sin esto no se podría borrar a nadie que haya guardado una versión.
CREATE FUNCTION dataset_version_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE'
      AND NEW.author_id IS NULL
      AND (to_jsonb(NEW) - 'author_id') = (to_jsonb(OLD) - 'author_id') THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'dataset_version is immutable: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER dataset_version_immutable
  BEFORE UPDATE OR DELETE ON "dataset_version"
  FOR EACH ROW EXECUTE FUNCTION dataset_version_immutable();
--> statement-breakpoint
CREATE TRIGGER dataset_version_no_truncate
  BEFORE TRUNCATE ON "dataset_version"
  FOR EACH STATEMENT EXECUTE FUNCTION dataset_version_immutable();

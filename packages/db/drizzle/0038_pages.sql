CREATE TABLE "page" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"folder" text,
	"published_version_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "page_workspace_slug_unique" UNIQUE("workspace_id","slug"),
	CONSTRAINT "page_name_check" CHECK (char_length("page"."name") between 1 and 200),
	CONSTRAINT "page_slug_check" CHECK (char_length("page"."slug") between 1 and 80 and "page"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "page_folder_check" CHECK ("page"."folder" is null or char_length("page"."folder") between 1 and 300)
);
--> statement-breakpoint
CREATE TABLE "page_version" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"schema_version" integer NOT NULL,
	"document" jsonb NOT NULL,
	"dataset_ids" uuid[] NOT NULL,
	"author_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_version_number_unique" UNIQUE("page_id","number"),
	CONSTRAINT "page_version_page_id_unique" UNIQUE("page_id","id"),
	CONSTRAINT "page_version_number_check" CHECK ("page_version"."number" >= 1),
	CONSTRAINT "page_version_document_check" CHECK (coalesce(jsonb_typeof("page_version"."document") = 'object' and "page_version"."document" -> 'schemaVersion' = to_jsonb("page_version"."schema_version"), false)),
	CONSTRAINT "page_version_note_check" CHECK ("page_version"."note" is null or char_length("page_version"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "page" ADD CONSTRAINT "page_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page" ADD CONSTRAINT "page_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page" ADD CONSTRAINT "page_published_version_fk" FOREIGN KEY ("id","published_version_id") REFERENCES "public"."page_version"("page_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_version" ADD CONSTRAINT "page_version_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_version" ADD CONSTRAINT "page_version_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_version" ADD CONSTRAINT "page_version_page_fk" FOREIGN KEY ("workspace_id","page_id") REFERENCES "public"."page"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "page_version_dataset_ids_idx" ON "page_version" USING gin ("dataset_ids");--> statement-breakpoint
-- Una versión guardada de una página no cambia nunca (ADR 0159), igual que la de un dataset
-- (migración 0010). Se rechaza todo UPDATE y todo DELETE directo. Solo se permite lo que llega
-- desde el disparador de una clave foránea (pg_trigger_depth() mayor que 1):
-- - el borrado en cascada al eliminar su página o su espacio;
-- - dejar author_id en NULL al borrar a la persona que la guardó, sin cambiar otra columna.
CREATE FUNCTION page_version_immutable() RETURNS trigger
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
  RAISE EXCEPTION 'page_version is immutable: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER page_version_immutable
  BEFORE UPDATE OR DELETE ON "page_version"
  FOR EACH ROW EXECUTE FUNCTION page_version_immutable();
--> statement-breakpoint
CREATE TRIGGER page_version_no_truncate
  BEFORE TRUNCATE ON "page_version"
  FOR EACH STATEMENT EXECUTE FUNCTION page_version_immutable();

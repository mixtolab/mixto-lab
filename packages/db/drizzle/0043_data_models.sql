CREATE TABLE "data_model" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"published_version_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_model_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "data_model_name_check" CHECK (char_length("data_model"."name") between 1 and 120),
	CONSTRAINT "data_model_description_check" CHECK ("data_model"."description" is null or char_length("data_model"."description") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "data_model_draft" (
	"workspace_id" uuid NOT NULL,
	"model_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"base_version_id" uuid,
	"schema_version" integer NOT NULL,
	"document" jsonb NOT NULL,
	"revision" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_model_draft_pk" PRIMARY KEY("model_id","user_id"),
	CONSTRAINT "data_model_draft_revision_check" CHECK ("data_model_draft"."revision" >= 1),
	CONSTRAINT "data_model_draft_document_check" CHECK (coalesce(jsonb_typeof("data_model_draft"."document") = 'object' and "data_model_draft"."document" -> 'schemaVersion' = to_jsonb("data_model_draft"."schema_version"), false))
);
--> statement-breakpoint
CREATE TABLE "data_model_verification" (
	"workspace_id" uuid NOT NULL,
	"model_id" uuid NOT NULL,
	"measure" text NOT NULL,
	"version_id" uuid NOT NULL,
	"dataset_versions" jsonb NOT NULL,
	"verified_by" uuid,
	"verified_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_model_verification_pk" PRIMARY KEY("model_id","measure"),
	CONSTRAINT "data_model_verification_datasets_check" CHECK (coalesce(jsonb_typeof("data_model_verification"."dataset_versions") = 'object', false))
);
--> statement-breakpoint
CREATE TABLE "data_model_version" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"model_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"schema_version" integer NOT NULL,
	"document" jsonb NOT NULL,
	"dataset_ids" uuid[] NOT NULL,
	"author_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_model_version_number_unique" UNIQUE("model_id","number"),
	CONSTRAINT "data_model_version_model_id_unique" UNIQUE("model_id","id"),
	CONSTRAINT "data_model_version_number_check" CHECK ("data_model_version"."number" >= 1),
	CONSTRAINT "data_model_version_document_check" CHECK (coalesce(jsonb_typeof("data_model_version"."document") = 'object' and "data_model_version"."document" -> 'schemaVersion' = to_jsonb("data_model_version"."schema_version"), false)),
	CONSTRAINT "data_model_version_note_check" CHECK ("data_model_version"."note" is null or char_length("data_model_version"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "data_model" ADD CONSTRAINT "data_model_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_model" ADD CONSTRAINT "data_model_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_model" ADD CONSTRAINT "data_model_published_version_fk" FOREIGN KEY ("id","published_version_id") REFERENCES "public"."data_model_version"("model_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_model_draft" ADD CONSTRAINT "data_model_draft_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_model_draft" ADD CONSTRAINT "data_model_draft_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_model_draft" ADD CONSTRAINT "data_model_draft_model_fk" FOREIGN KEY ("workspace_id","model_id") REFERENCES "public"."data_model"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_model_draft" ADD CONSTRAINT "data_model_draft_base_version_fk" FOREIGN KEY ("model_id","base_version_id") REFERENCES "public"."data_model_version"("model_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_model_verification" ADD CONSTRAINT "data_model_verification_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_model_verification" ADD CONSTRAINT "data_model_verification_verified_by_user_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_model_verification" ADD CONSTRAINT "data_model_verification_model_fk" FOREIGN KEY ("workspace_id","model_id") REFERENCES "public"."data_model"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_model_verification" ADD CONSTRAINT "data_model_verification_version_fk" FOREIGN KEY ("model_id","version_id") REFERENCES "public"."data_model_version"("model_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_model_version" ADD CONSTRAINT "data_model_version_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_model_version" ADD CONSTRAINT "data_model_version_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_model_version" ADD CONSTRAINT "data_model_version_model_fk" FOREIGN KEY ("workspace_id","model_id") REFERENCES "public"."data_model"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "data_model_workspace_name_idx" ON "data_model" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
CREATE INDEX "data_model_version_dataset_ids_idx" ON "data_model_version" USING gin ("dataset_ids");--> statement-breakpoint
-- Una versión guardada de un modelo no cambia nunca, igual que la de un dataset (migración 0010):
-- se rechaza todo UPDATE y DELETE directo. Solo llega lo que viene del disparador de una clave
-- foránea: el borrado en cascada de su modelo o su espacio, y dejar author_id en NULL al borrar a
-- la persona que la guardó.
CREATE FUNCTION data_model_version_immutable() RETURNS trigger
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
  RAISE EXCEPTION 'data_model_version is immutable: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER data_model_version_immutable
  BEFORE UPDATE OR DELETE ON "data_model_version"
  FOR EACH ROW EXECUTE FUNCTION data_model_version_immutable();
--> statement-breakpoint
CREATE TRIGGER data_model_version_no_truncate
  BEFORE TRUNCATE ON "data_model_version"
  FOR EACH STATEMENT EXECUTE FUNCTION data_model_version_immutable();

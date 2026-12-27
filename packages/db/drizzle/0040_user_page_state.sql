CREATE TABLE "user_page_state" (
	"workspace_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"schema_version" integer NOT NULL,
	"document" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_page_state_pk" PRIMARY KEY("page_id","user_id"),
	CONSTRAINT "user_page_state_document_check" CHECK (coalesce(jsonb_typeof("user_page_state"."document") = 'object' and "user_page_state"."document" -> 'schemaVersion' = to_jsonb("user_page_state"."schema_version"), false))
);
--> statement-breakpoint
ALTER TABLE "user_page_state" ADD CONSTRAINT "user_page_state_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_page_state" ADD CONSTRAINT "user_page_state_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_page_state" ADD CONSTRAINT "user_page_state_page_fk" FOREIGN KEY ("workspace_id","page_id") REFERENCES "public"."page"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_page_state_user_idx" ON "user_page_state" USING btree ("user_id");
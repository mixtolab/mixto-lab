CREATE TABLE "analyst_settings" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"api_key_sealed" text NOT NULL,
	"questions_per_day" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "analyst_settings_questions_per_day_check" CHECK ("analyst_settings"."questions_per_day" is null or "analyst_settings"."questions_per_day" between 1 and 1000)
);
--> statement-breakpoint
CREATE TABLE "analyst_turn" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"outcome" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"cost_usd" double precision,
	CONSTRAINT "analyst_turn_outcome_check" CHECK ("analyst_turn"."outcome" is null or "analyst_turn"."outcome" in ('ok', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "analyst_settings" ADD CONSTRAINT "analyst_settings_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analyst_settings" ADD CONSTRAINT "analyst_settings_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analyst_turn" ADD CONSTRAINT "analyst_turn_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "analyst_turn_person_idx" ON "analyst_turn" USING btree ("workspace_id","user_id","created_at" DESC NULLS LAST);
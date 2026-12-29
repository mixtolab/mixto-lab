CREATE TABLE "agent_call" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid,
	"grant_id" uuid,
	"grant_name" text,
	"tool" text,
	"effect" text,
	"input_fingerprint" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"outcome" text,
	"reason" text,
	"duration_ms" integer,
	"reply_bytes" integer,
	"rows" integer,
	"cut" boolean,
	"uncertain" boolean,
	"sources" jsonb,
	CONSTRAINT "agent_call_outcome_check" CHECK ("agent_call"."outcome" is null or "agent_call"."outcome" in ('ok', 'denied', 'limited', 'rejected', 'interrupted', 'withheld', 'failed')),
	CONSTRAINT "agent_call_finished_check" CHECK (("agent_call"."outcome" is null) = ("agent_call"."finished_at" is null)),
	CONSTRAINT "agent_call_fingerprint_check" CHECK ("agent_call"."input_fingerprint" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "agent_call_sources_check" CHECK ("agent_call"."sources" is null or jsonb_typeof("agent_call"."sources") = 'array')
);
--> statement-breakpoint
CREATE TABLE "agent_call_limited" (
	"workspace_id" uuid NOT NULL,
	"subject_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"reason" text NOT NULL,
	"minute" timestamp with time zone NOT NULL,
	"calls" integer NOT NULL,
	CONSTRAINT "agent_call_limited_subject_id_tool_reason_minute_pk" PRIMARY KEY("subject_id","tool","reason","minute"),
	CONSTRAINT "agent_call_limited_reason_check" CHECK ("agent_call_limited"."reason" in ('per_minute', 'per_day', 'agents_off')),
	CONSTRAINT "agent_call_limited_calls_check" CHECK ("agent_call_limited"."calls" >= 1)
);
--> statement-breakpoint
CREATE TABLE "agent_call_window" (
	"subject_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"calls" integer NOT NULL,
	CONSTRAINT "agent_call_window_calls_check" CHECK ("agent_call_window"."calls" >= 1)
);
--> statement-breakpoint
CREATE TABLE "agent_settings" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"calls_per_day" integer,
	"retention_days" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "agent_settings_calls_per_day_check" CHECK ("agent_settings"."calls_per_day" is null or "agent_settings"."calls_per_day" between 1 and 1000000),
	CONSTRAINT "agent_settings_retention_days_check" CHECK ("agent_settings"."retention_days" is null or "agent_settings"."retention_days" between 1 and 3650)
);
--> statement-breakpoint
ALTER TABLE "agent_call" ADD CONSTRAINT "agent_call_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_call_limited" ADD CONSTRAINT "agent_call_limited_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_call_window" ADD CONSTRAINT "agent_call_window_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_settings" ADD CONSTRAINT "agent_settings_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_settings" ADD CONSTRAINT "agent_settings_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_call_workspace_time_idx" ON "agent_call" USING btree ("workspace_id","started_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_call_started_idx" ON "agent_call" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "agent_call_limited_workspace_idx" ON "agent_call_limited" USING btree ("workspace_id","minute");
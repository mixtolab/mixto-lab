CREATE TABLE "data_request" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"asked_by" uuid,
	"kind" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"note" text NOT NULL,
	"dataset_id" uuid,
	"model_id" uuid,
	"page_id" uuid,
	"subject" text,
	"part" text,
	"part_label" text,
	"proposal" jsonb,
	"proposal_text" text,
	"answer" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_request_kind_check" CHECK ("data_request"."kind" in ('data', 'change', 'measure')),
	CONSTRAINT "data_request_state_check" CHECK ("data_request"."state" in ('open', 'done', 'declined')),
	CONSTRAINT "data_request_note_check" CHECK (char_length("data_request"."note") <= 1000 and ("data_request"."note" <> '' or "data_request"."kind" = 'measure')),
	CONSTRAINT "data_request_answer_check" CHECK ("data_request"."answer" is null or char_length("data_request"."answer") between 1 and 500),
	CONSTRAINT "data_request_proposal_check" CHECK (coalesce(("data_request"."kind" = 'measure') = (jsonb_typeof("data_request"."proposal") = 'object'), "data_request"."kind" <> 'measure')),
	CONSTRAINT "data_request_decided_check" CHECK (("data_request"."state" = 'open') = ("data_request"."decided_at" is null))
);
--> statement-breakpoint
ALTER TABLE "data_request" ADD CONSTRAINT "data_request_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_request" ADD CONSTRAINT "data_request_asked_by_user_id_fk" FOREIGN KEY ("asked_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_request" ADD CONSTRAINT "data_request_dataset_id_dataset_id_fk" FOREIGN KEY ("dataset_id") REFERENCES "public"."dataset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_request" ADD CONSTRAINT "data_request_model_id_data_model_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."data_model"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_request" ADD CONSTRAINT "data_request_page_id_page_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."page"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_request" ADD CONSTRAINT "data_request_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "data_request_workspace_idx" ON "data_request" USING btree ("workspace_id","state","created_at");--> statement-breakpoint
CREATE INDEX "data_request_asked_by_idx" ON "data_request" USING btree ("asked_by");--> statement-breakpoint
CREATE INDEX "data_request_dataset_idx" ON "data_request" USING btree ("dataset_id");--> statement-breakpoint
CREATE INDEX "data_request_model_idx" ON "data_request" USING btree ("model_id");
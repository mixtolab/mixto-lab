CREATE TABLE "page_open" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"user_id" uuid,
	"ready_ms" integer,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_open_ready_ms_check" CHECK ("page_open"."ready_ms" is null or "page_open"."ready_ms" >= 0)
);
--> statement-breakpoint
ALTER TABLE "member" ADD COLUMN "last_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "usage_since" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "page_open" ADD CONSTRAINT "page_open_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_open" ADD CONSTRAINT "page_open_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_open" ADD CONSTRAINT "page_open_page_fk" FOREIGN KEY ("workspace_id","page_id") REFERENCES "public"."page"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "page_open_page_idx" ON "page_open" USING btree ("page_id","opened_at");--> statement-breakpoint
CREATE INDEX "page_open_opened_at_idx" ON "page_open" USING btree ("opened_at");--> statement-breakpoint
CREATE INDEX "page_open_user_idx" ON "page_open" USING btree ("user_id");
CREATE TABLE "query_run_prune_day" (
	"workspace_id" uuid NOT NULL,
	"day" date NOT NULL,
	"runs" integer NOT NULL,
	"first_at" timestamp with time zone NOT NULL,
	"last_at" timestamp with time zone NOT NULL,
	"last_older_than" timestamp with time zone NOT NULL,
	"retention_days" integer NOT NULL,
	CONSTRAINT "query_run_prune_day_workspace_id_day_pk" PRIMARY KEY("workspace_id","day"),
	CONSTRAINT "query_run_prune_day_runs_check" CHECK ("query_run_prune_day"."runs" >= 1)
);
--> statement-breakpoint
ALTER TABLE "query_run_prune_day" ADD CONSTRAINT "query_run_prune_day_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;
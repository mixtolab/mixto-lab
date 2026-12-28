ALTER TABLE "connection" ADD COLUMN "agent_output" text;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "agent_min_rows" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "agent_extremes" text DEFAULT 'ranges' NOT NULL;--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_agent_output_check" CHECK ("connection"."agent_output" in ('structure', 'aggregates', 'rows'));--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_agent_min_rows_check" CHECK ("connection"."agent_min_rows" >= 1);--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_agent_extremes_check" CHECK ("connection"."agent_extremes" in ('none', 'ranges', 'all'));
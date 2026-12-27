ALTER TABLE "connection" ADD COLUMN "query_confirm_read_mb" integer;--> statement-breakpoint
ALTER TABLE "query_run" ADD COLUMN "read_unconfirmed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_confirm_read_check" CHECK (coalesce("connection"."query_confirm_read_mb", 1) >= 1);
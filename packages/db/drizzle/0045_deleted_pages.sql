ALTER TABLE "page" DROP CONSTRAINT "page_workspace_slug_unique";--> statement-breakpoint
ALTER TABLE "page" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "page_workspace_slug_unique" ON "page" USING btree ("workspace_id","slug") WHERE "page"."deleted_at" is null;
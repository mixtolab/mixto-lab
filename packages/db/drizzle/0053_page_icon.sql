ALTER TABLE "page" ADD COLUMN "icon" text;--> statement-breakpoint
ALTER TABLE "page" ADD CONSTRAINT "page_icon_check" CHECK ("page"."icon" is null or "page"."icon" ~ '^[a-z][a-z-]{0,39}$');
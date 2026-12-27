ALTER TABLE "connection" ADD COLUMN "cache_policy" text;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "cache_seconds" integer;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "cache_daily_at" text;--> statement-breakpoint
ALTER TABLE "dataset" ADD COLUMN "cache_policy" text;--> statement-breakpoint
ALTER TABLE "dataset" ADD COLUMN "cache_seconds" integer;--> statement-breakpoint
ALTER TABLE "dataset" ADD COLUMN "cache_daily_at" text;--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_cache_policy_check" CHECK (coalesce(
      ("connection"."cache_policy" is null and "connection"."cache_seconds" is null and "connection"."cache_daily_at" is null)
      or ("connection"."cache_policy" in ('none', 'manual') and "connection"."cache_seconds" is null and "connection"."cache_daily_at" is null)
      or ("connection"."cache_policy" = 'duration' and "connection"."cache_seconds" between 1 and 31536000 and "connection"."cache_daily_at" is null)
      or ("connection"."cache_policy" = 'daily_at' and "connection"."cache_seconds" is null and "connection"."cache_daily_at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
      false));--> statement-breakpoint
ALTER TABLE "dataset" ADD CONSTRAINT "dataset_cache_policy_check" CHECK (coalesce(
      ("dataset"."cache_policy" is null and "dataset"."cache_seconds" is null and "dataset"."cache_daily_at" is null)
      or ("dataset"."cache_policy" in ('none', 'manual') and "dataset"."cache_seconds" is null and "dataset"."cache_daily_at" is null)
      or ("dataset"."cache_policy" = 'duration' and "dataset"."cache_seconds" between 1 and 31536000 and "dataset"."cache_daily_at" is null)
      or ("dataset"."cache_policy" = 'daily_at' and "dataset"."cache_seconds" is null and "dataset"."cache_daily_at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
      false));
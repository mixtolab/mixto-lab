ALTER TABLE "dataset_column_class" ADD COLUMN "confirmed_version_id" uuid;--> statement-breakpoint
ALTER TABLE "dataset_row_policy" ADD COLUMN "confirmed_version_id" uuid;--> statement-breakpoint
-- What was already marked was marked looking at the last version there was then (ADR 0349).
UPDATE "dataset_column_class" AS r SET "confirmed_version_id" = (
  SELECT v."id" FROM "dataset_version" AS v
   WHERE v."dataset_id" = r."dataset_id" AND v."created_at" <= r."created_at"
   ORDER BY v."number" DESC LIMIT 1
) WHERE r."column_name" ~ '^column_[1-9][0-9]*$';--> statement-breakpoint
-- What was already marked was marked looking at the last version there was then (ADR 0349).
UPDATE "dataset_row_policy" AS r SET "confirmed_version_id" = (
  SELECT v."id" FROM "dataset_version" AS v
   WHERE v."dataset_id" = r."dataset_id" AND v."created_at" <= r."created_at"
   ORDER BY v."number" DESC LIMIT 1
) WHERE r."column_name" ~ '^column_[1-9][0-9]*$';--> statement-breakpoint
ALTER TABLE "dataset_column_class" ADD CONSTRAINT "dataset_column_class_confirmed_fk" FOREIGN KEY ("dataset_id","confirmed_version_id") REFERENCES "public"."dataset_version"("dataset_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_row_policy" ADD CONSTRAINT "dataset_row_policy_confirmed_fk" FOREIGN KEY ("dataset_id","confirmed_version_id") REFERENCES "public"."dataset_version"("dataset_id","id") ON DELETE no action ON UPDATE no action;
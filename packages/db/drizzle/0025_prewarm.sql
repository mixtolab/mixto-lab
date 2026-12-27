ALTER TABLE "dataset" ADD COLUMN "prewarm_user_id" uuid;--> statement-breakpoint
ALTER TABLE "dataset" ADD COLUMN "prewarm_next_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "dataset" ADD CONSTRAINT "dataset_prewarm_user_id_user_id_fk" FOREIGN KEY ("prewarm_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dataset_prewarm_idx" ON "dataset" USING btree ("prewarm_next_at") WHERE "dataset"."prewarm_user_id" is not null;
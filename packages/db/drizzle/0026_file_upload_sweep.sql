CREATE TABLE "file_upload_gc" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"upload_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"target" text NOT NULL,
	"run_after" timestamp with time zone NOT NULL,
	"claim_id" uuid,
	"claim_until" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_upload_gc_kind_check" CHECK ("file_upload_gc"."kind" in ('object', 'folder')),
	CONSTRAINT "file_upload_gc_target_check" CHECK (char_length("file_upload_gc"."target") between 1 and 512),
	CONSTRAINT "file_upload_gc_attempts_check" CHECK ("file_upload_gc"."attempts" >= 0),
	CONSTRAINT "file_upload_gc_claim_check" CHECK (("file_upload_gc"."claim_id" is null) = ("file_upload_gc"."claim_until" is null))
);
--> statement-breakpoint
CREATE TABLE "file_upload_part" (
	"workspace_id" uuid NOT NULL,
	"upload_id" uuid NOT NULL,
	"part_index" integer NOT NULL,
	"storage_key" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_upload_part_upload_id_part_index_pk" PRIMARY KEY("upload_id","part_index"),
	CONSTRAINT "file_upload_part_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "file_upload_part_index_check" CHECK ("file_upload_part"."part_index" >= 0 and "file_upload_part"."part_index" < 10000),
	CONSTRAINT "file_upload_part_size_check" CHECK ("file_upload_part"."size_bytes" > 0),
	CONSTRAINT "file_upload_part_key_check" CHECK (char_length("file_upload_part"."storage_key") between 1 and 512)
);
--> statement-breakpoint
ALTER TABLE "file_upload" ADD COLUMN "lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "file_upload" ADD COLUMN "lease_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "file_upload" ADD COLUMN "discarding_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "file_upload" ADD COLUMN "claim_id" uuid;--> statement-breakpoint
ALTER TABLE "file_upload" ADD COLUMN "claim_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "file_upload" ADD COLUMN "cleanup_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "file_upload" ADD COLUMN "cleanup_next_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "file_upload" ADD CONSTRAINT "file_upload_workspace_id_unique" UNIQUE("workspace_id","id");--> statement-breakpoint
ALTER TABLE "file_upload_gc" ADD CONSTRAINT "file_upload_gc_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_upload_part" ADD CONSTRAINT "file_upload_part_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_upload_part" ADD CONSTRAINT "file_upload_part_upload_fk" FOREIGN KEY ("workspace_id","upload_id") REFERENCES "public"."file_upload"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "file_upload_gc_kind_target_idx" ON "file_upload_gc" USING btree ("kind","target");--> statement-breakpoint
CREATE INDEX "file_upload_gc_due_idx" ON "file_upload_gc" USING btree ("run_after","id");--> statement-breakpoint
CREATE INDEX "file_upload_sweep_idx" ON "file_upload" USING btree ("cleanup_next_at","created_at") WHERE "file_upload"."table_name" is null;--> statement-breakpoint
ALTER TABLE "file_upload" ADD CONSTRAINT "file_upload_lease_check" CHECK ("file_upload"."lease_count" >= 0 and ("file_upload"."lease_count" = 0) = ("file_upload"."lease_until" is null));--> statement-breakpoint
ALTER TABLE "file_upload" ADD CONSTRAINT "file_upload_claim_check" CHECK (("file_upload"."claim_id" is null) = ("file_upload"."claim_until" is null) and ("file_upload"."claim_id" is null or "file_upload"."discarding_at" is not null));--> statement-breakpoint
ALTER TABLE "file_upload" ADD CONSTRAINT "file_upload_cleanup_check" CHECK ("file_upload"."cleanup_attempts" >= 0 and ("file_upload"."cleanup_attempts" = 0) = ("file_upload"."cleanup_next_at" is null));
--> statement-breakpoint
INSERT INTO "file_upload_part" ("workspace_id", "upload_id", "part_index", "storage_key", "size_bytes", "created_at")
SELECT
	u."workspace_id",
	u."id",
	gs."part_index",
	'uploads/' || u."workspace_id"::text || '/' || u."id"::text || '/part-' || lpad(gs."part_index"::text, 6, '0') || '.bin',
	CASE
		WHEN gs."part_index" = u."part_count" - 1
			THEN (u."size_bytes" - u."part_size"::bigint * (u."part_count" - 1))::integer
		ELSE u."part_size"
	END,
	u."created_at"
FROM "file_upload" u
CROSS JOIN LATERAL generate_series(0, u."part_count" - 1) AS gs("part_index")
WHERE u."status" = 'stored'
ON CONFLICT ("upload_id", "part_index") DO NOTHING;

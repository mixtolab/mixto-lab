CREATE TABLE "agent_grant" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"scope" text NOT NULL,
	"secret_hash" text NOT NULL,
	"secret_ending" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_grant_secret_hash_unique" UNIQUE("secret_hash"),
	CONSTRAINT "agent_grant_scope_check" CHECK ("agent_grant"."scope" in ('structure', 'data', 'drafts')),
	CONSTRAINT "agent_grant_name_check" CHECK (char_length("agent_grant"."name") between 1 and 80),
	CONSTRAINT "agent_grant_secret_hash_check" CHECK ("agent_grant"."secret_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "agent_grant_secret_ending_check" CHECK (char_length("agent_grant"."secret_ending") = 4),
	CONSTRAINT "agent_grant_expires_check" CHECK ("agent_grant"."expires_at" > "agent_grant"."created_at"),
	CONSTRAINT "agent_grant_revoked_check" CHECK ("agent_grant"."revoked_by" is null or "agent_grant"."revoked_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "agent_grant" ADD CONSTRAINT "agent_grant_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_grant" ADD CONSTRAINT "agent_grant_revoked_by_user_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_grant" ADD CONSTRAINT "agent_grant_is_member_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."member"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_grant_member_idx" ON "agent_grant" USING btree ("workspace_id","user_id");
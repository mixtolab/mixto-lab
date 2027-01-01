CREATE TABLE "sign_in_provider" (
	"kind" text PRIMARY KEY NOT NULL,
	"enabled" boolean NOT NULL,
	"client_id" text,
	"secret_sealed" text,
	"team_id" text,
	"key_id" text,
	"issuer" text,
	"name" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "sign_in_provider_kind_check" CHECK ("sign_in_provider"."kind" in ('google', 'apple', 'other')),
	CONSTRAINT "sign_in_provider_client_check" CHECK (("sign_in_provider"."client_id" is null) = ("sign_in_provider"."secret_sealed" is null) and ("sign_in_provider"."client_id" is not null or "sign_in_provider"."kind" = 'google')),
	CONSTRAINT "sign_in_provider_apple_check" CHECK (("sign_in_provider"."kind" = 'apple') = ("sign_in_provider"."team_id" is not null) and ("sign_in_provider"."kind" = 'apple') = ("sign_in_provider"."key_id" is not null)),
	CONSTRAINT "sign_in_provider_other_check" CHECK (("sign_in_provider"."kind" = 'other') = ("sign_in_provider"."issuer" is not null) and ("sign_in_provider"."kind" = 'other') = ("sign_in_provider"."name" is not null))
);
--> statement-breakpoint
ALTER TABLE "sign_in_provider" ADD CONSTRAINT "sign_in_provider_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
CREATE TABLE "connection" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"connector_id" text NOT NULL,
	"settings_version" integer NOT NULL,
	"config" jsonb NOT NULL,
	"last_tested_at" timestamp with time zone,
	"last_test_ok" boolean,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connection_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "connection_name_check" CHECK (char_length("connection"."name") between 1 and 100),
	CONSTRAINT "connection_settings_version_check" CHECK ("connection"."settings_version" >= 1),
	CONSTRAINT "connection_config_object_check" CHECK (jsonb_typeof("connection"."config") = 'object'),
	CONSTRAINT "connection_last_test_check" CHECK (("connection"."last_tested_at" is null) = ("connection"."last_test_ok" is null))
);
--> statement-breakpoint
CREATE TABLE "connection_secret" (
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"field" text NOT NULL,
	"value" text NOT NULL,
	"key_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connection_secret_connection_id_field_pk" PRIMARY KEY("connection_id","field"),
	CONSTRAINT "connection_secret_sealed_check" CHECK ("connection_secret"."value" ~ '^mxs1[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]+$' and split_part("connection_secret"."value", '.', 2) = "connection_secret"."key_id")
);
--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_secret" ADD CONSTRAINT "connection_secret_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_secret" ADD CONSTRAINT "connection_secret_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connection"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "connection_workspace_name_idx" ON "connection" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
CREATE INDEX "connection_secret_key_idx" ON "connection_secret" USING btree ("key_id");
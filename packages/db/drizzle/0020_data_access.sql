CREATE TABLE "dataset_column_class" (
	"workspace_id" uuid NOT NULL,
	"dataset_id" uuid NOT NULL,
	"column_name" text NOT NULL,
	"class" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_column_class_dataset_id_column_name_pk" PRIMARY KEY("dataset_id","column_name"),
	CONSTRAINT "dataset_column_class_class_check" CHECK ("dataset_column_class"."class" in ('sensitive', 'hidden')),
	CONSTRAINT "dataset_column_class_column_check" CHECK (char_length("dataset_column_class"."column_name") between 1 and 300)
);
--> statement-breakpoint
CREATE TABLE "dataset_row_policy" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"dataset_id" uuid NOT NULL,
	"column_name" text NOT NULL,
	"attribute_id" uuid NOT NULL,
	"operator" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_row_policy_operator_check" CHECK ("dataset_row_policy"."operator" in ('in')),
	CONSTRAINT "dataset_row_policy_column_check" CHECK (char_length("dataset_row_policy"."column_name") between 1 and 300)
);
--> statement-breakpoint
CREATE TABLE "user_attribute" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value_type" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_attribute_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "user_attribute_key_check" CHECK ("user_attribute"."key" ~ '^[a-z][a-z0-9_]{0,39}$'),
	CONSTRAINT "user_attribute_type_check" CHECK ("user_attribute"."value_type" in ('text', 'number'))
);
--> statement-breakpoint
CREATE TABLE "user_attribute_value" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"attribute_id" uuid NOT NULL,
	"user_id" uuid,
	"group_id" uuid,
	"is_all" boolean DEFAULT false NOT NULL,
	"value" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_attribute_value_subject_check" CHECK (("user_attribute_value"."user_id" is null) <> ("user_attribute_value"."group_id" is null)),
	CONSTRAINT "user_attribute_value_value_check" CHECK (("user_attribute_value"."is_all" and "user_attribute_value"."value" is null) or (not "user_attribute_value"."is_all" and "user_attribute_value"."value" is not null and char_length("user_attribute_value"."value") between 1 and 200))
);
--> statement-breakpoint
ALTER TABLE "dataset_column_class" ADD CONSTRAINT "dataset_column_class_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_column_class" ADD CONSTRAINT "dataset_column_class_dataset_fk" FOREIGN KEY ("workspace_id","dataset_id") REFERENCES "public"."dataset"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_row_policy" ADD CONSTRAINT "dataset_row_policy_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_row_policy" ADD CONSTRAINT "dataset_row_policy_dataset_fk" FOREIGN KEY ("workspace_id","dataset_id") REFERENCES "public"."dataset"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dataset_row_policy" ADD CONSTRAINT "dataset_row_policy_attribute_fk" FOREIGN KEY ("workspace_id","attribute_id") REFERENCES "public"."user_attribute"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_attribute" ADD CONSTRAINT "user_attribute_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_attribute_value" ADD CONSTRAINT "user_attribute_value_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_attribute_value" ADD CONSTRAINT "user_attribute_value_attribute_fk" FOREIGN KEY ("workspace_id","attribute_id") REFERENCES "public"."user_attribute"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_attribute_value" ADD CONSTRAINT "user_attribute_value_member_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."member"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_attribute_value" ADD CONSTRAINT "user_attribute_value_group_fk" FOREIGN KEY ("workspace_id","group_id") REFERENCES "public"."group"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dataset_row_policy_rule_idx" ON "dataset_row_policy" USING btree ("dataset_id","column_name","attribute_id");--> statement-breakpoint
CREATE INDEX "dataset_row_policy_attribute_idx" ON "dataset_row_policy" USING btree ("attribute_id");--> statement-breakpoint
CREATE UNIQUE INDEX "user_attribute_workspace_key_idx" ON "user_attribute" USING btree ("workspace_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "user_attribute_value_user_idx" ON "user_attribute_value" USING btree ("attribute_id","user_id",coalesce("value", '')) WHERE "user_attribute_value"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "user_attribute_value_group_idx" ON "user_attribute_value" USING btree ("attribute_id","group_id",coalesce("value", '')) WHERE "user_attribute_value"."group_id" is not null;--> statement-breakpoint
CREATE INDEX "user_attribute_value_workspace_user_idx" ON "user_attribute_value" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX "user_attribute_value_workspace_group_idx" ON "user_attribute_value" USING btree ("workspace_id","group_id");
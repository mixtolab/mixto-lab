-- La restricción única de "group" va primero: la clave foránea de group_member la necesita.
ALTER TABLE "group" ADD CONSTRAINT "group_workspace_id_unique" UNIQUE("workspace_id","id");--> statement-breakpoint
ALTER TABLE "group_member" ADD CONSTRAINT "group_member_same_workspace_group_fk" FOREIGN KEY ("workspace_id","group_id") REFERENCES "public"."group"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_member" ADD CONSTRAINT "group_member_is_member_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."member"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_member_workspace_user_idx" ON "group_member" USING btree ("workspace_id","user_id");

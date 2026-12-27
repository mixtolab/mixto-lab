-- Los lugares vigentes son préstamos con vencimiento (ADR 0034): se vacían, porque cada uno pasa a
-- decir de quién es y no hay a quién atribuir los de antes. La actualización exige detener antes las
-- instancias viejas (ADR 0114, como en otro cambio). Los trabajos abiertos que apuntaban a un lugar
-- pierden el apunte: al reclamarlos piden uno nuevo, y quien corría se recupera por el reclamo.
-- La tabla se toma entera desde el principio y hasta que la migración confirma: una instancia vieja
-- que insertara un lugar entre vaciarla y agregarle la columna obligatoria haría fallar la migración
-- entera. Esa inserción espera, y al confirmarse la migración falla por la columna nueva.
LOCK TABLE "query_slot" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DELETE FROM "query_slot";--> statement-breakpoint
UPDATE "query_job" SET "slot_id" = NULL WHERE "slot_id" IS NOT NULL AND "status" IN ('queued', 'running');--> statement-breakpoint
CREATE TABLE "query_person_lock" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "query_job" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "query_slot" ADD COLUMN "user_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "query_slot" ADD COLUMN "background" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "query_slot" ADD COLUMN "max_concurrent" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "query_slot" ADD COLUMN "max_per_person" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "query_person_lock" ADD CONSTRAINT "query_person_lock_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_slot" ADD CONSTRAINT "query_slot_user_id_query_person_lock_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."query_person_lock"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "query_job_user_claimed_idx" ON "query_job" USING btree ("user_id","claimed_at") WHERE "query_job"."claimed_at" is not null;--> statement-breakpoint
CREATE INDEX "query_job_person_pending_idx" ON "query_job" USING btree ("user_id") WHERE "query_job"."status" in ('queued', 'running') and "query_job"."refresh_key" is null and "query_job"."origin" <> 'prewarm';--> statement-breakpoint
CREATE INDEX "query_slot_user_idx" ON "query_slot" USING btree ("user_id","state");--> statement-breakpoint
ALTER TABLE "query_slot" ADD CONSTRAINT "query_slot_limits_check" CHECK ("query_slot"."max_concurrent" >= 1 and "query_slot"."max_per_person" >= 1);
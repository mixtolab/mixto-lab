CREATE TABLE "auth_throttle" (
	"key" text PRIMARY KEY NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"last_attempt_at" timestamp with time zone NOT NULL,
	"blocked_until" timestamp with time zone,
	CONSTRAINT "auth_throttle_failures_check" CHECK ("auth_throttle"."failures" >= 0)
);
--> statement-breakpoint
CREATE INDEX "auth_throttle_last_attempt_idx" ON "auth_throttle" USING btree ("last_attempt_at");--> statement-breakpoint
-- Antes de exigir minúsculas se pasa a minúsculas lo que ya esté guardado. Si dos personas
-- tienen el mismo correo y solo difieren en mayúsculas, la migración se detiene por el correo
-- repetido: eso lo resuelve una persona, no se puede decidir aquí cuál cuenta queda.
UPDATE "invitation" SET "email" = lower("email") WHERE "email" <> lower("email");--> statement-breakpoint
UPDATE "user" SET "email" = lower("email") WHERE "email" <> lower("email");--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_email_lowercase_check" CHECK ("invitation"."email" = lower("invitation"."email"));--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_email_lowercase_check" CHECK ("user"."email" = lower("user"."email"));
DROP INDEX "connection_workspace_name_idx";--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "deleting_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "deleting_by" uuid;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "deletion_tried_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_deleting_by_user_id_fk" FOREIGN KEY ("deleting_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connection_deleting_idx" ON "connection" USING btree ("deleting_at") WHERE "connection"."deleting_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "connection_workspace_name_idx" ON "connection" USING btree ("workspace_id",lower("name")) WHERE "connection"."deleting_at" is null;--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_deleting_check" CHECK ("connection"."deleting_at" is not null or ("connection"."deleting_by" is null and "connection"."deletion_tried_at" is null));
--> statement-breakpoint
-- Una conexión marcada como "en borrado" no admite nada nuevo que la mantenga viva: ni un dataset,
-- ni una subida, ni una tabla cargada, ni que le muevan uno que ya existía (ADR 0056). Qué tablas
-- tienen que pasar por aquí lo comprueba `connection-live.test.ts` contra el catálogo de la base. Lo hace la base y no cada ruta de la app, porque
-- la fila se inserta en transacciones de varios lugares (el almacén de materialización incluido),
-- y porque la revisión y la inserción tienen que ser una sola cosa: el disparador toma la fila de
-- la conexión (`FOR KEY SHARE`, el mismo candado que pide la clave foránea) en la transacción de
-- la inserción. Si el borrado tiene la fila tomada (`FOR UPDATE`), espera, y al soltarse ve la
-- marca; si llegó primero la inserción, el borrado espera y cuenta el dataset nuevo.
CREATE FUNCTION connection_assert_live() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  marked timestamptz;
BEGIN
  SELECT deleting_at INTO marked FROM "connection"
    WHERE workspace_id = NEW.workspace_id AND id = NEW.connection_id
    FOR KEY SHARE;
  IF marked IS NOT NULL THEN
    RAISE EXCEPTION 'The connection is being deleted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'connection_not_deleting';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER dataset_connection_live
  BEFORE INSERT ON "dataset"
  FOR EACH ROW EXECUTE FUNCTION connection_assert_live();
--> statement-breakpoint
CREATE TRIGGER dataset_connection_moved_live
  BEFORE UPDATE OF connection_id ON "dataset"
  FOR EACH ROW WHEN (OLD.connection_id IS DISTINCT FROM NEW.connection_id)
  EXECUTE FUNCTION connection_assert_live();
--> statement-breakpoint
CREATE TRIGGER file_upload_connection_live
  BEFORE INSERT ON "file_upload"
  FOR EACH ROW EXECUTE FUNCTION connection_assert_live();
--> statement-breakpoint
CREATE TRIGGER file_upload_connection_moved_live
  BEFORE UPDATE OF connection_id ON "file_upload"
  FOR EACH ROW WHEN (OLD.connection_id IS DISTINCT FROM NEW.connection_id)
  EXECUTE FUNCTION connection_assert_live();
--> statement-breakpoint
CREATE TRIGGER materialization_connection_live
  BEFORE INSERT ON "materialization"
  FOR EACH ROW EXECUTE FUNCTION connection_assert_live();
--> statement-breakpoint
CREATE TRIGGER materialization_connection_moved_live
  BEFORE UPDATE OF connection_id ON "materialization"
  FOR EACH ROW WHEN (OLD.connection_id IS DISTINCT FROM NEW.connection_id)
  EXECUTE FUNCTION connection_assert_live();
--> statement-breakpoint
CREATE TRIGGER materialization_reload_live
  BEFORE UPDATE OF status ON "materialization"
  FOR EACH ROW WHEN (NEW.status = 'loading')
  EXECUTE FUNCTION connection_assert_live();

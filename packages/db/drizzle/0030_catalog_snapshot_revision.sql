-- La versión del índice del catálogo que la app guarda en memoria (ADR 0078): un valor al
-- azar por cada escritura de la fila. No sirven el número de transacción (`xmin`), un contador ni
-- una secuencia: al restaurar un respaldo la base los vuelve a dar, y la hora de lectura puede
-- repetirse. Un valor al azar es lo único que una restauración no repite.
--
-- Las fotos que ya existen reciben cada una su valor: el valor por defecto se calcula fila por
-- fila. Agregar la columna reescribe la tabla, que tiene una fila por conexión.
ALTER TABLE "catalog_snapshot" ADD COLUMN "revision" uuid DEFAULT gen_random_uuid() NOT NULL;
--> statement-breakpoint
-- Lo que sigue va a mano: drizzle-kit no genera disparadores. El valor lo pone la base en cada
-- INSERT y en cada UPDATE, venga de donde venga (el refresco, una clave foránea que vacía
-- `read_by`, una conversión de documentos, una sentencia a mano), y pisa el que traiga la
-- sentencia: que cambie no depende de que quien escribe se acuerde.
CREATE FUNCTION catalog_snapshot_new_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.revision := gen_random_uuid();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER catalog_snapshot_new_revision
  BEFORE INSERT OR UPDATE ON "catalog_snapshot"
  FOR EACH ROW EXECUTE FUNCTION catalog_snapshot_new_revision();

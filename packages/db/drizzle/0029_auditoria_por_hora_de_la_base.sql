-- La lista de auditoría se ordena por (at, id), de la más nueva a la más vieja (ADR 0077).
-- El índice nuevo tiene el espacio, la hora y el id: sirve al filtro de espacio y de rango de
-- horas, al orden (recorrido hacia atrás) y a la comparación de fila de la página siguiente. El
-- de (espacio, at) queda como su prefijo y se quita. No cambia ninguna fila.
--
-- El orden va a mano y no como lo genera drizzle-kit: primero se crea el índice nuevo y después
-- se quita el viejo. Quitar un índice toma el candado más fuerte sobre la tabla hasta que la
-- transacción confirma; si fuera primero, la lista de auditoría no se podría leer mientras se
-- construye el nuevo. No lo inviertas al regenerar (migration-0029.test.ts lo comprueba).
CREATE INDEX "audit_log_workspace_at_id_idx" ON "audit_log" USING btree ("workspace_id","at","id");--> statement-breakpoint
DROP INDEX "audit_log_workspace_at_idx";

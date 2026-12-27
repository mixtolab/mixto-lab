-- Al borrar una persona, la clave foránea de audit_log.actor_id deja ese campo en NULL.
-- La versión anterior del disparador rechazaba ese UPDATE, así que no se podía borrar a nadie
-- que tuviera filas de auditoría. Ahora se permite solo ese caso: llega desde el disparador de
-- la clave foránea (pg_trigger_depth() mayor que 1), deja actor_id en NULL y no cambia ninguna
-- otra columna. Todo otro UPDATE, y todo DELETE o TRUNCATE directo, se sigue rechazando.
CREATE OR REPLACE FUNCTION audit_log_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE'
      AND NEW.actor_id IS NULL
      AND (to_jsonb(NEW) - 'actor_id') = (to_jsonb(OLD) - 'actor_id') THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'audit_log is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- Un espacio de trabajo conserva al menos un propietario. El código lo decide antes
-- (decideMemberChange en @mixto/core); la base lo vuelve a comprobar, por si dos cambios
-- llegan a la vez o una ruta se salta la regla.
--
-- Se rechaza quitar o degradar al último miembro con rol 'owner', también cuando la fila se va
-- porque se borró a la persona. Borrar el espacio completo sí se permite: para entonces el
-- espacio ya no existe.
--
-- La escritura sobre la fila del espacio (que no cambia ningún dato) pone en fila los cambios de
-- propietarios de un mismo espacio: sin ella, dos transacciones que degradan cada una a un
-- propietario distinto no se verían entre sí y el espacio quedaría sin ninguno. Tiene que ser
-- una escritura y no solo un candado: con aislamiento REPEATABLE READ la segunda transacción
-- sigue mirando la foto de cuando empezó, y solo una escritura sobre la misma fila la hace
-- fallar (error de serialización) en vez de dejarla pasar.
CREATE FUNCTION member_keep_one_owner() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.role = 'owner' AND NEW.workspace_id = OLD.workspace_id THEN
    RETURN NULL;
  END IF;
  UPDATE "workspace" SET updated_at = updated_at WHERE id = OLD.workspace_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "member" WHERE workspace_id = OLD.workspace_id AND role = 'owner'
  ) THEN
    RAISE EXCEPTION 'workspace % must keep at least one owner', OLD.workspace_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'member_keep_one_owner', TABLE = 'member';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER member_keep_one_owner
  AFTER DELETE OR UPDATE OF role, workspace_id ON "member"
  FOR EACH ROW WHEN (OLD.role = 'owner')
  EXECUTE FUNCTION member_keep_one_owner();

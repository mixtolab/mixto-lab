/**
 * La pasada que vuelve a sellar los secretos guardados cuando la llave maestra rota. Al poner
 * una llave nueva en `MASTER_KEY` y la anterior en `MASTER_KEY_READ_ONLY`, lo guardado sigue
 * abriendo con la anterior; esta pasada lo vuelve a sellar con la nueva, de a un lote por
 * llamada al punto de entrada de tareas, hasta que no queda nada con la anterior y se puede
 * retirar.
 *
 * Toma solo lo que la caja sabe abrir: un secreto sellado con una llave que la instalación ya no
 * tiene no se puede rotar, y queda donde está (lo cuenta `remaining`, para la pantalla de
 * salud de una fase siguiente). Un secreto que alguien cambió mientras tanto no se pisa.
 *
 * Cada lote deja constancia en la auditoría (`secrets.resealed`, ADR 0113), una fila por espacio al
 * que se le volvió a sellar algo. La fila se escribe en la misma transacción que los cambios del
 * lote: si el lote no se completa, no queda ni la fila ni el cambio, y si queda, la fila dice lo
 * que de verdad pasó. La fila lleva cuántos, desde qué llaves y hacia cuál (por su identificador,
 * nunca la llave ni nada derivado de ella), y si en ese espacio no quedó nada por rotar.
 *
 * Dos instancias no hacen un lote a la vez: cada lote toma el turno de la instalación (una fila de
 * `app_setting`, con `for update skip locked`). Quien no lo consigue no espera ni cuelga: lo dice
 * (`busy`) y lo hace la siguiente llamada. Así lo que dice cada fila, "lo que queda", es lo que
 * había al cerrarse un lote que nadie más estaba cambiando. La fila del turno guarda además la hora
 * de base del último lote que dejó filas, y un lote que empezó antes que ese no escribe: así la
 * fila más reciente de un espacio, por su hora, es también la que tiene los datos más nuevos.
 *
 * El lote es una transacción que tiene tomados el turno y los secretos que ya cambió. Si la
 * instancia que lo corre se queda detenida a la mitad sin morir (un proceso pausado, una red que
 * se cae sin avisar), la base no se entera y nadie más podría rotar ni guardar esos secretos. Por
 * eso la transacción lleva su propio plazo de sesión ociosa (`RESEAL_IDLE_TIMEOUT_MS`): pasado
 * ese rato sin que la instancia pida nada, la base cierra la sesión, deshace el lote entero y
 * suelta el turno y las filas. No se pierde nada: lo hace la siguiente llamada.
 */
import { type SecretBox, secretErrorReason } from "@mixto/core";
import {
  appSetting,
  connectionSecret,
  connectionSecretContext,
  type DatabaseExecutor,
  recordAudit,
} from "@mixto/db";
import { and, asc, count, eq, inArray, ne, sql } from "drizzle-orm";

/** Cuántos secretos se vuelven a sellar en cada llamada. */
export const RESEAL_BATCH = 200;

/** La fila de `app_setting` que da el turno de la pasada. Guarda la hora del último lote. */
export const RESEAL_TURN_SETTING = "secrets.reseal_turn";

/**
 * Cuánto puede quedar la transacción del lote sin pedir nada antes de que la base la cierre
 * (`idle_in_transaction_session_timeout`, solo en esta transacción). Entre dos sentencias del lote
 * la instancia solo vuelve a sellar un secreto, que toma milisegundos. Una instancia que tarda más
 * que esto entre dos sentencias pierde el lote, que se deshace entero y se reintenta en la
 * siguiente llamada; nunca queda un lote a medias.
 */
export const RESEAL_IDLE_TIMEOUT_MS = 30_000;

/**
 * Quién corrió la pasada, como queda en la auditoría: `tick` es la llamada al punto de entrada
 * de tareas (la que autoriza `TICK_SECRET`); `direct` es quien la llama sin decir de dónde.
 */
export type ResealOrigin = "tick" | "direct";

export interface ResealResult {
  /** Los que quedaron con la llave de hoy. */
  resealed: number;
  /** Los que no abrieron con la llave que dicen: alterados o con otro contexto. */
  failed: number;
  /** Los que siguen con otra llave después de esta pasada, incluidos los de llaves que ya no están. */
  remaining: number;
  /** Solo si es verdadero: otra instancia tenía el turno y esta pasada no hizo nada. */
  busy?: true;
}

export interface ResealOptions {
  limit?: number;
  origin?: ResealOrigin;
  /** El plazo de sesión ociosa de la transacción del lote. Sin él, `RESEAL_IDLE_TIMEOUT_MS`. */
  idleTimeoutMs?: number;
}

async function countRemaining(db: DatabaseExecutor, currentKeyId: string): Promise<number> {
  const [left] = await db
    .select({ n: count() })
    .from(connectionSecret)
    .where(ne(connectionSecret.keyId, currentKeyId));
  return left?.n ?? 0;
}

interface WorkspaceTally {
  resealed: number;
  failed: number;
  from: Set<string>;
}

export async function resealConnectionSecrets(
  db: DatabaseExecutor,
  box: SecretBox,
  options: ResealOptions = {},
): Promise<ResealResult> {
  const older = box.keyIds.filter((id) => id !== box.currentKeyId);
  if (older.length === 0) {
    return { resealed: 0, failed: 0, remaining: await countRemaining(db, box.currentKeyId) };
  }
  const limit = options.limit ?? RESEAL_BATCH;
  const origin = options.origin ?? "direct";
  const idleTimeoutMs = Math.max(1, Math.floor(options.idleTimeoutMs ?? RESEAL_IDLE_TIMEOUT_MS));
  // La fila del turno existe antes de pedirla, fuera de la transacción del lote: dos instancias
  // que la crean a la vez no se esperan más que una sentencia.
  await db
    .insert(appSetting)
    .values({ key: RESEAL_TURN_SETTING, value: {} })
    .onConflictDoNothing({ target: appSetting.key });

  return db.transaction(async (tx): Promise<ResealResult> => {
    // Antes que nada, el plazo: vale desde aquí hasta el fin de la transacción y solo en ella.
    await tx.execute(
      sql`select set_config('idle_in_transaction_session_timeout', ${`${idleTimeoutMs}ms`}, true)`,
    );
    // El turno, y que su último lote haya empezado antes que este. La hora de una fila de auditoría
    // es la del inicio de su transacción (`now()`), y la lista las ordena por ella (ADR 0077): una
    // transacción que empezó antes pero tomó el turno después que otra dejaría una fila más
    // vieja con datos más nuevos, y "la fila más reciente" diría una cosa falsa. Esa se salta.
    // La condición de la hora va entera entre paréntesis: `and` no los pone, y sin ellos el `or`
    // valdría para cualquier fila de `app_setting` que tuviera una hora, no solo la del turno.
    const turn = await tx
      .select({ key: appSetting.key })
      .from(appSetting)
      .where(
        and(
          eq(appSetting.key, RESEAL_TURN_SETTING),
          sql`((${appSetting.value} ->> 'lastBatchAt') is null or (${appSetting.value} ->> 'lastBatchAt')::timestamptz < now())`,
        ),
      )
      .for("update", { skipLocked: true });
    if (turn.length === 0) {
      return {
        resealed: 0,
        failed: 0,
        remaining: await countRemaining(tx, box.currentKeyId),
        busy: true,
      };
    }

    const rows = await tx
      .select({
        workspaceId: connectionSecret.workspaceId,
        connectionId: connectionSecret.connectionId,
        field: connectionSecret.field,
        value: connectionSecret.value,
        keyId: connectionSecret.keyId,
      })
      .from(connectionSecret)
      .where(inArray(connectionSecret.keyId, older))
      .orderBy(asc(connectionSecret.connectionId), asc(connectionSecret.field))
      .limit(limit);

    const tally = new Map<string, WorkspaceTally>();
    const tallyOf = (workspaceId: string): WorkspaceTally => {
      let entry = tally.get(workspaceId);
      if (!entry) {
        entry = { resealed: 0, failed: 0, from: new Set() };
        tally.set(workspaceId, entry);
      }
      return entry;
    };
    let resealed = 0;
    let failed = 0;
    for (const row of rows) {
      const context = connectionSecretContext(row.workspaceId, row.connectionId, row.field);
      let value: string;
      try {
        value = await box.reseal(row.value, context);
      } catch (error) {
        if (secretErrorReason(error) === null) throw error;
        failed += 1;
        tallyOf(row.workspaceId).failed += 1;
        continue;
      }
      const updated = await tx
        .update(connectionSecret)
        .set({ value, keyId: box.currentKeyId })
        .where(
          and(
            eq(connectionSecret.connectionId, row.connectionId),
            eq(connectionSecret.field, row.field),
            // Solo si nadie lo cambió entretanto.
            eq(connectionSecret.value, row.value),
          ),
        )
        .returning({ field: connectionSecret.field });
      if (updated.length > 0) {
        resealed += updated.length;
        const entry = tallyOf(row.workspaceId);
        entry.resealed += updated.length;
        entry.from.add(row.keyId);
      }
    }

    // Lo que queda por espacio, contado dentro de la misma transacción y con el turno tomado: es
    // lo que la fila de auditoría de ese espacio afirma.
    const leftByWorkspace = await tx
      .select({ workspaceId: connectionSecret.workspaceId, n: count() })
      .from(connectionSecret)
      .where(ne(connectionSecret.keyId, box.currentKeyId))
      .groupBy(connectionSecret.workspaceId);
    const left = new Map(leftByWorkspace.map((entry) => [entry.workspaceId, entry.n]));
    const remaining = leftByWorkspace.reduce((sum, entry) => sum + entry.n, 0);

    for (const [workspaceId, entry] of tally) {
      if (entry.resealed === 0) continue;
      const workspaceRemaining = left.get(workspaceId) ?? 0;
      await recordAudit(tx, {
        workspaceId,
        actorId: null,
        action: "secrets.resealed",
        entityType: "connection_secret",
        after: {
          origin,
          resealed: entry.resealed,
          failed: entry.failed,
          remaining: workspaceRemaining,
          complete: workspaceRemaining === 0,
          fromKeyIds: [...entry.from].sort(),
          toKeyId: box.currentKeyId,
        },
      });
    }
    if ([...tally.values()].some((entry) => entry.resealed > 0)) {
      await tx
        .update(appSetting)
        .set({ value: sql`jsonb_build_object('lastBatchAt', now())` })
        .where(eq(appSetting.key, RESEAL_TURN_SETTING));
    }
    return { resealed, failed, remaining };
  });
}

/**
 * Cargar y quitar una materialización: el almacén guarda las filas y la tabla `materialization`
 * lleva la cuenta de lo que hay (ADR 0033). Quien llama ya decidió que puede hacerlo: aquí no se
 * revisan permisos de personas, se cuida que la cuenta y el almacén digan lo mismo.
 *
 * Una carga:
 * 1. Toma el nombre: la fila queda `loading`, con el número de esta carga. Si el nombre es de otra
 *    conexión, o hay otra carga en curso de hace menos de una hora, no sigue. Tampoco sigue si
 *    quien llama leyó la fila antes (`replaces`) y desde entonces otra carga la tomó o se quitó,
 *    ni si pidió una tabla nueva (`onlyNew`) y con ese nombre ya hay una cargada.
 *    Lo que se va a anotar (`resourceLoad`) se revisa antes de este paso: un origen que no se
 *    puede guardar no llega a cambiar la tabla.
 * 2. Pide al almacén que cargue y cambie la tabla de una vez, y le pasa lo que la cuenta hace con
 *    la carga (`account`): dejar la fila `ready` con las columnas, las filas, la hora y cómo se
 *    leyó (`resourceLoad`). El almacén lo corre en la misma transacción en que cambia la tabla
 *    (ADR 0069): las dos cosas se confirman juntas o ninguna. Quien llama puede sumar un paso suyo
 *    (`onReady`) que corre ahí mismo, con la fila ya `ready`: lo que anote ese paso se confirma o
 *    se deshace junto con la tabla y su fila (ADR 0105).
 * 3. Si salió bien, la fila ya quedó `ready`; si no, `failed` con el error, y lo que se consultaba
 *    antes sigue ahí, con sus columnas, su hora y su origen de antes. Si el proceso muere en
 *    cualquier punto, la fila y la tabla dicen lo mismo: la carga anterior entera o la nueva entera.
 *
 * Quitar se lleva la tabla y la fila juntas, en una transacción del almacén (ADR 0069).
 *
 * El registro de auditoría anota cada carga terminada y cada materialización quitada, con nombres
 * y cantidades, nunca con valores.
 */
import { SourceError, toSourceErrorData } from "@mixto/connectors";
import {
  AppError,
  isAppError,
  isUuid,
  MATERIALIZATION_FINGERPRINT_MAX_LENGTH,
  type MaterializationColumns,
  materializationColumnsDocument,
  type ResourceLoad,
  resourceLoadDocument,
} from "@mixto/core";
import { type Database, type DatabaseExecutor, materialization, recordAudit } from "@mixto/db";
import { and, eq, sql } from "drizzle-orm";
import { checkTableName } from "./names";
import type { LoadAccountStep, MaterializationStore, StoreColumn, StoreRows } from "./types";

/** Una carga que lleva más que esto se da por abandonada: otra puede tomar su lugar. */
export const MATERIALIZATION_STALE_LOAD_MS = 60 * 60 * 1000;
/**
 * Lo más que dura una carga: se corta sola antes de que otra pueda tomar su lugar, con un margen
 * para relojes que no coinciden del todo entre instancias. Así una carga que siguió corriendo
 * nunca pone su tabla encima de la de otra más nueva.
 */
export const MATERIALIZATION_MAX_LOAD_MS = 50 * 60 * 1000;

export type MaterializationRecord = typeof materialization.$inferSelect;

/**
 * Un paso de quien llama, dentro de la transacción en que el almacén cambia la tabla y la fila
 * queda `ready` (ADR 0105). Recibe la transacción y la fila como quedó. Si falla, la tabla y la
 * fila vuelven a lo de antes y la carga falla con ese error: nunca queda lo uno sin lo otro.
 *
 * Corre dentro de la transacción del almacén, así que debe ser corto, tocar solo la base de la
 * app (por `tx`) y no esperar a nada de afuera: lo lento (borrar archivos, hablar con una red) va
 * después de que `materialize` vuelve. Debe poderse repetir sin daño.
 */
export type MaterializedStep = (
  tx: DatabaseExecutor,
  record: MaterializationRecord,
) => Promise<void>;

export interface MaterializeRequest {
  readonly workspaceId: string;
  readonly connectionId: string;
  /** El nombre con que se escribe en la consulta. */
  readonly table: string;
  readonly columns: readonly StoreColumn[];
  readonly rows: StoreRows;
  /** La huella del origen, para saber después si cambió. */
  readonly sourceFingerprint?: string | null;
  /**
   * Cómo se leyó de su fuente lo que se carga, para volver a leerlo igual (ADR 0091). Se anota
   * junto con las columnas, en la transacción en que el almacén cambia la tabla (ADR 0069), y una
   * carga que falla no lo cambia: describe siempre los datos que se consultan. Sin él, la tabla
   * queda sin origen que refrescar.
   */
  readonly resourceLoad?: ResourceLoad | null;
  /**
   * La tabla que esta carga viene a reemplazar: la fila que quien llama vio antes de pedirla. Al
   * tomar el nombre se comprueba, con la fila ya bloqueada, que la fila de ese nombre siga siendo
   * esa. Si ya no existe (se quitó, o el nombre es ahora de otra fila), `not_found`. Una carga con
   * `replaces` nunca crea la fila.
   *
   * Con `loadId`, además, que ninguna carga la haya tomado desde que se leyó (toda carga le cambia
   * el número al tomarla); si la tomó otra, `conflict` con motivo `changed`. Lo da quien carga con
   * algo que sacó de la fila: un refresco vuelve a leer la fuente con las opciones anotadas en
   * ella. Sin esto, entre leer la fila y tomar el nombre cabe una carga entera: el refresco
   * pisaría con las opciones de antes un cambio que terminó entre medio, o volvería a crear una
   * tabla recién quitada. Quien trae sus propias opciones (cargar de nuevo desde el formulario) no
   * lo da: dice qué tabla reemplaza, no en qué estado la vio (revisión de la tarea 28, ADR 0091).
   */
  readonly replaces?: { readonly id: string; readonly loadId?: string | null };
  /**
   * La carga es de una tabla nueva: si con ese nombre ya hay una tabla cargada (una fila que
   * terminó alguna carga), no sigue: `conflict` con motivo `table_exists` y cuál es (`tableId`).
   * Reemplazar una tabla se pide diciendo cuál (`replaces`), nunca por coincidir en el nombre: si
   * no, cargar con un nombre ya usado se lleva sin aviso la tabla y su origen. Una fila que nunca
   * terminó una carga (una primera que falló o quedó abandonada) no tiene nada que perder, y se
   * toma. No va junto con `replaces`.
   */
  readonly onlyNew?: boolean;
  /**
   * Lo que quien llama anota junto con la carga, en la misma transacción (ADR 0105). Opcional: sin
   * él, la carga es la de siempre. Una carga que falla no lo corre, y una que lo corre y falla se
   * deshace entera.
   */
  readonly onReady?: MaterializedStep;
  readonly maxRows?: number;
  /** Lo más que puede durar esta carga. Nunca más que `MATERIALIZATION_MAX_LOAD_MS`. */
  readonly maxLoadMs?: number;
  readonly signal?: AbortSignal;
  /** Quién pidió la carga. Vacío si la pidió una tarea. */
  readonly actorId: string | null;
  /** El reloj. Para las pruebas. */
  readonly now?: () => Date;
}

function conflict(
  reason: "table_taken" | "loading" | "changed" | "table_exists",
  more: Record<string, unknown> = {},
): AppError {
  return new AppError("conflict", "The materialization cannot be changed now", {
    details: { reason, ...more },
  });
}

/** El error como se guarda en la fila: el de la fuente completo, o el código y el motivo. */
function storedError(error: unknown): Record<string, unknown> {
  const source = toSourceErrorData(error);
  if (source !== null) return { code: "source_error", source };
  if (!isAppError(error)) return { code: "internal" };
  const reason = typeof error.details.reason === "string" ? error.details.reason : null;
  return { code: error.code, reason };
}

function checkRequest(request: MaterializeRequest): void {
  if (!isUuid(request.workspaceId) || !isUuid(request.connectionId)) {
    throw new AppError("validation_failed", "The materialization request is not valid", {
      details: { reason: "invalid_reference" },
    });
  }
  checkTableName(request.table);
  const expected = request.replaces;
  if (
    expected !== undefined &&
    (!isUuid(expected.id) ||
      (expected.loadId !== undefined && expected.loadId !== null && !isUuid(expected.loadId)) ||
      request.onlyNew === true)
  ) {
    throw new AppError("validation_failed", "The materialization request is not valid", {
      details: { reason: "invalid_reference" },
    });
  }
  const print = request.sourceFingerprint;
  if (
    print !== undefined &&
    print !== null &&
    (print.length === 0 || print.length > MATERIALIZATION_FINGERPRINT_MAX_LENGTH)
  ) {
    throw new AppError("validation_failed", "The source fingerprint is not valid", {
      details: { reason: "invalid_fingerprint" },
    });
  }
}

/**
 * Carga una tabla de una conexión desde su fuente y deja la cuenta al día. El nombre sigue siendo
 * único en el espacio (una conexión no toma el de otra), pero la tabla vive en el lugar de la
 * conexión (ADR 0064). Devuelve la fila como quedó. Si la carga falla, la fila queda `failed` y
 * el error sigue su camino.
 */
export async function materialize(
  db: Database,
  store: MaterializationStore,
  request: MaterializeRequest,
): Promise<MaterializationRecord> {
  checkRequest(request);
  const now = request.now ?? (() => new Date());
  const { workspaceId, connectionId, table } = request;
  const loadId = crypto.randomUUID();
  // Lo que se va a anotar se revisa antes de tocar nada. Si no se puede guardar (un valor que el
  // documento no admite), se sabe aquí y no después de que el almacén cambió la tabla: ahí la
  // fila quedaría `loading` una hora, describiendo una tabla que ya no es la suya (revisión).
  const resourceLoad =
    request.resourceLoad === undefined || request.resourceLoad === null
      ? null
      : resourceLoadDocument.serialize(request.resourceLoad);
  const expected = request.replaces;

  // 1. Tomar el nombre.
  const claimed = await db.transaction(async (tx) => {
    const startedAt = now();
    // Quien viene a reemplazar una fila que leyó no la crea: si ya no está, se quitó.
    if (expected === undefined) {
      await tx
        .insert(materialization)
        .values({
          workspaceId,
          connectionId,
          tableName: table,
          status: "loading",
          loadId,
          loadStartedAt: startedAt,
          createdBy: request.actorId,
        })
        .onConflictDoNothing();
    }
    const [row] = await tx
      .select()
      .from(materialization)
      .where(
        and(eq(materialization.workspaceId, workspaceId), eq(materialization.tableName, table)),
      )
      .for("update");
    if (expected !== undefined) {
      // La fila que se leyó ya no está (se quitó, o el nombre es ahora de otra fila).
      if (row === undefined || row.id !== expected.id) {
        throw new AppError("not_found", "The materialization does not exist");
      }
      // Otra carga la tomó desde que se leyó: lo que se leyó de ella ya no vale.
      if (expected.loadId !== undefined && row.loadId !== expected.loadId) {
        throw conflict("changed");
      }
    }
    if (row === undefined) throw new AppError("internal", "The materialization row is missing");
    if (row.loadId === loadId) return row;
    if (row.connectionId !== connectionId) throw conflict("table_taken");
    const busy =
      row.status === "loading" &&
      row.loadStartedAt !== null &&
      startedAt.getTime() - row.loadStartedAt.getTime() < MATERIALIZATION_STALE_LOAD_MS;
    if (busy) throw conflict("loading");
    // Se pidió una tabla nueva y con ese nombre ya hay una cargada: no se reemplaza sin decirlo.
    if (request.onlyNew === true && row.refreshedAt !== null) {
      throw conflict("table_exists", { tableId: row.id });
    }
    const [taken] = await tx
      .update(materialization)
      .set({
        status: "loading",
        loadId,
        loadStartedAt: startedAt,
        error: null,
        updatedAt: startedAt,
      })
      .where(eq(materialization.id, row.id))
      .returning();
    if (taken === undefined) throw new AppError("internal", "The materialization row is missing");
    return taken;
  });

  // 2. Cargar, con su plazo (`MATERIALIZATION_MAX_LOAD_MS`).
  const maxLoadMs = Math.min(
    MATERIALIZATION_MAX_LOAD_MS,
    Math.max(1, Math.floor(request.maxLoadMs ?? MATERIALIZATION_MAX_LOAD_MS)),
  );
  const deadline = new AbortController();
  const timer = setTimeout(() => {
    deadline.abort(new SourceError("timeout", "The load took longer than allowed"));
  }, maxLoadMs);
  timer.unref();
  const signal =
    request.signal === undefined
      ? deadline.signal
      : AbortSignal.any([request.signal, deadline.signal]);
  // 3. Dejar la cuenta al día: lo hace el almacén dentro de la transacción en que cambia la tabla
  // (ADR 0069), con lo que quedó cargado. Se confirma todo o nada.
  let done: MaterializationRecord | undefined;
  const account: LoadAccountStep = async (tx, loaded) => {
    const columns: MaterializationColumns = {
      columns: loaded.columns.map((column) => ({ ...column })),
    };
    const document = materializationColumnsDocument.serialize(columns);
    const finishedAt = now();
    const [ready] = await tx
      .update(materialization)
      .set({
        status: "ready",
        columns: document,
        rowCount: loaded.rowCount,
        sourceFingerprint: request.sourceFingerprint ?? null,
        resourceLoad,
        refreshedAt: finishedAt,
        error: null,
        updatedAt: finishedAt,
      })
      .where(and(eq(materialization.id, claimed.id), eq(materialization.loadId, loadId)))
      .returning();
    // Otra carga tomó el nombre mientras esta corría (esta pasó de una hora), o la fila se quitó:
    // el cambio de tabla se deshace y la otra manda.
    if (ready === undefined) throw conflict("loading");
    await recordAudit(tx, {
      workspaceId,
      actorId: request.actorId,
      action: "materialization.refreshed",
      entityType: "materialization",
      entityId: ready.id,
      after: {
        table,
        connectionId,
        rowCount: loaded.rowCount,
        columnCount: loaded.columns.length,
      },
    });
    // El paso de quien llama, en la misma transacción: si falla, también la fila y la tabla se
    // deshacen (ADR 0105).
    if (request.onReady !== undefined) await request.onReady(tx, ready);
    done = ready;
  };
  try {
    await store.replaceTable({
      workspaceId,
      connectionId,
      table,
      loadId,
      columns: request.columns,
      rows: request.rows,
      account,
      signal,
      ...(request.maxRows === undefined ? {} : { maxRows: request.maxRows }),
    });
  } catch (error) {
    // Solo pasa a `failed` lo que sigue `loading` con el número de esta carga. Si el almacén
    // confirmó el cambio y la respuesta se perdió (la conexión cayó al confirmar), la fila ya
    // quedó `ready` con la tabla nueva y no se toca: esa carga terminó (la revisión).
    const [failed] = await db
      .update(materialization)
      .set({ status: "failed", error: storedError(error), updatedAt: now() })
      .where(
        and(
          eq(materialization.id, claimed.id),
          eq(materialization.loadId, loadId),
          eq(materialization.status, "loading"),
        ),
      )
      .returning({ id: materialization.id });
    if (failed === undefined) {
      const [landed] = await db
        .select()
        .from(materialization)
        .where(
          and(
            eq(materialization.id, claimed.id),
            eq(materialization.loadId, loadId),
            eq(materialization.status, "ready"),
          ),
        );
      if (landed !== undefined) return landed;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
  // Un almacén que cambió la tabla sin correr el paso de la cuenta dejó la fila sin su carga: es
  // una falla del almacén, y se dice.
  if (done === undefined) {
    throw new AppError("internal", "The store changed the table without its materialization row");
  }
  return done;
}

/**
 * Un paso de quien llama, dentro de la transacción en que el almacén quita la tabla y su fila se
 * borra (ADR 0105, revisión): el espejo de `MaterializedStep`. Recibe la transacción y la fila que
 * se quitó. Si falla, la tabla y la fila vuelven y la baja falla con ese error.
 *
 * Vale lo mismo que para el otro paso: corto, solo la base de la app (por `tx`), sin esperar a
 * nada de afuera, y se puede repetir sin daño.
 */
export type RemovedStep = (tx: DatabaseExecutor, record: MaterializationRecord) => Promise<void>;

export interface RemoveMaterializationRequest {
  readonly workspaceId: string;
  readonly materializationId: string;
  readonly actorId: string | null;
  /**
   * Lo que quien llama anota junto con la baja, en la misma transacción (ADR 0105, revisión).
   * Opcional: sin él, la baja es la de siempre. Una baja que no quita nada (`conflict`) no lo
   * corre, y una que lo corre y falla se deshace entera.
   */
  readonly onRemoved?: RemovedStep;
  readonly now?: () => Date;
}

/**
 * Quita una materialización: su tabla del almacén y su fila, de una vez (ADR 0069). El almacén
 * quita la tabla y, en la misma transacción y con el candado con que una carga pone la suya, corre
 * el paso de la cuenta: quitar la fila si todavía nombra la carga que se leyó, y anotarlo.
 *
 * - Si una carga tomó el nombre desde que se leyó la fila (puso su tabla o todavía no), la fila ya
 *   nombra otra carga: no se quita nada, la tabla vuelve y responde `conflict`. Manda esa carga.
 * - Si la fila sigue nombrando una carga dada por abandonada que en verdad sigue viva, la fila y
 *   la tabla se van juntas, y esa carga, al llegar a poner su tabla, ya no encuentra su fila y no
 *   pone nada. No depende de cuánto tarde.
 *
 * Nunca queda una tabla que se puede consultar y que la app ya no muestra, ni una fila lista sin
 * su tabla.
 *
 * Quien llama puede sumar un paso suyo (`onRemoved`) que corre ahí mismo, con la fila ya quitada:
 * lo que anote se confirma o se deshace junto con la baja (ADR 0105, revisión).
 */
export async function removeMaterialization(
  db: Database,
  store: MaterializationStore,
  request: RemoveMaterializationRequest,
): Promise<void> {
  const { workspaceId, materializationId } = request;
  const now = request.now ?? (() => new Date());
  if (!isUuid(workspaceId) || !isUuid(materializationId)) {
    throw new AppError("not_found", "The materialization does not exist");
  }
  const [row] = await db
    .select()
    .from(materialization)
    .where(
      and(eq(materialization.workspaceId, workspaceId), eq(materialization.id, materializationId)),
    );
  if (row === undefined) throw new AppError("not_found", "The materialization does not exist");
  const loading =
    row.status === "loading" &&
    row.loadStartedAt !== null &&
    now().getTime() - row.loadStartedAt.getTime() < MATERIALIZATION_STALE_LOAD_MS;
  if (loading) throw conflict("loading");

  let removed = false;
  // La tabla es de la conexión que la cargó (ADR 0064): se quita de su lugar, y de ningún otro.
  await store.dropTable({ workspaceId, connectionId: row.connectionId }, row.tableName, {
    account: async (tx) => {
      const [gone] = await tx
        .delete(materialization)
        .where(
          and(
            eq(materialization.id, row.id),
            eq(materialization.connectionId, row.connectionId),
            eq(materialization.tableName, row.tableName),
            row.loadId === null
              ? sql`${materialization.loadId} is null`
              : eq(materialization.loadId, row.loadId),
          ),
        )
        .returning();
      // Una carga tomó el nombre desde que se leyó la fila: la baja se deshace entera.
      if (gone === undefined) throw conflict("loading");
      await recordAudit(tx, {
        workspaceId,
        actorId: request.actorId,
        action: "materialization.deleted",
        entityType: "materialization",
        entityId: gone.id,
        before: { table: gone.tableName, connectionId: gone.connectionId, rowCount: gone.rowCount },
      });
      // El paso de quien llama, en la misma transacción: si falla, la tabla y la fila vuelven
      // (ADR 0105, revisión).
      if (request.onRemoved !== undefined) await request.onRemoved(tx, gone);
      removed = true;
    },
  });
  // Un almacén que quitó la tabla sin correr el paso de la cuenta dejó la fila sin su tabla: es
  // una falla del almacén, y se dice.
  if (!removed) {
    throw new AppError("internal", "The store removed the table without its materialization row");
  }
}

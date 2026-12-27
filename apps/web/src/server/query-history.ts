/**
 * El historial de ejecuciones (tarea 30 de F1, ADR 0090): una sola forma de listar `query_run`,
 * con filtros y por páginas. La usan la pestaña "Ejecuciones" del editor y, más adelante, el
 * agente: los dos entran por `GET /api/w/[slug]/queries/runs` con el actor de la persona.
 *
 * Quién ve qué:
 *
 * - `audit.view` ("ver auditoría y uso") ve las ejecuciones de todas las personas del espacio.
 * - `query.edit` ve las propias. Pedir las de otra persona es un rechazo (`forbidden`), no una
 *   lista vacía: así no se confunde "nadie ejecutó" con "no puedes verlo".
 * - Sin ninguno de los dos, nada.
 * - Todo va acotado al espacio de quien pide; nada de lo que llega por la dirección llega al SQL
 *   sin validar.
 *
 * Lo que sale es una lista cerrada de campos (`lib/run-history-api.ts`): ni la huella de los
 * valores, ni el `error` guardado tal cual. El campo `error` se decide aquí, al leer y no solo al
 * guardar, porque una fila escrita antes de que existiera una política trae el mensaje completo:
 *
 * - El código, la clase y el mensaje fijo del conector los ve quien lista.
 * - El mensaje original de la fuente (`sourceMessage`) puede repetir un valor de una fila o el de
 *   un parámetro que escribió otra persona (ADR 0031): solo lo ve quien corrió esa ejecución, si
 *   hoy puede editar consultas y ve toda la conexión (la misma regla con que se le mostró al
 *   ejecutar). Si no se puede saber, no se muestra. Va escrito sin credenciales y recortado.
 * - Nada más del `error` guardado sale: ni las columnas que nombra una política, ni lo que traiga
 *   de más.
 *
 * Las cifras de lo que leyó la fuente se deciden igual, al leer. Lo que una ejecución leyó
 * (`bytesRead`) es de antes del filtro de filas: a quien hoy no recibe todas las filas de ese
 * dataset le diría cuánto hay de lo que no ve, y eligiendo los valores con que ejecuta lo sondea
 * (ADR 0090, revisión). Entonces:
 *
 * - `bytesRead` no se entrega a quien tiene una restricción de filas sobre el dataset de la
 *   ejecución, sea suya o de otra persona.
 * - De la ejecución de otra persona tampoco se le entregan `rowCount`, `resultBytes` ni
 *   `truncatedBy`: son las filas que recibió esa otra persona, que pueden ser las que ella no ve.
 *   De las propias sí: es lo que ella misma recibió.
 * - Sin dataset (una consulta suelta, o se borró), decide la conexión: se entregan a quien hoy la
 *   ve entera. Sin conexión no se puede saber, y no se entregan.
 * - La fila lo dice con `sizesWithheld`, para que nadie lea un vacío como un cero.
 *
 * El orden es por la hora de la base (`created_at`) y, a igual hora, por `id`, de la más nueva a
 * la más vieja, como la auditoría (ADR 0077). Se usa el mismo cursor, con microsegundos.
 */
import { type Actor, AppError, assertCan, can, scrub } from "@mixto/core";
import {
  type AuditCursor,
  type Database,
  encodeAuditCursor,
  parseAuditCursor,
  queryRun,
  user,
} from "@mixto/db";
import { rowsHeldBack } from "@mixto/query";
import { and, desc, eq, gte, lt, type SQL, sql } from "drizzle-orm";
import {
  RUN_HISTORY_DEFAULT_PAGE,
  RUN_HISTORY_MAX_PAGE,
  type RunErrorDto,
  type RunHistoryDto,
  type RunHistoryItemDto,
  type RunHistoryQuery,
} from "@/lib/run-history-api";
import { connectionAccess, datasetAccessDecision } from "./data-access";

/** Lo más largo que sale de un mensaje de error, en caracteres. */
export const RUN_ERROR_TEXT_MAX = 300;

type RunRow = typeof queryRun.$inferSelect;

/** Un cursor de la lista: lo mismo que el de la auditoría (`{ at, id }` con microsegundos). */
export type RunCursor = AuditCursor;

/** Lo que se le pide al servicio: lo de la ruta, con las fechas ya como instantes. */
export type RunHistoryFilter = Omit<RunHistoryQuery, "after" | "from" | "to"> & {
  from?: Date;
  to?: Date;
  after?: RunCursor;
};

/** Corta un texto a `max` caracteres (sin partir un carácter), y dice si cortó. */
function clip(text: string, max: number): { text: string; truncated: boolean } {
  const chars = Array.from(text);
  return chars.length <= max
    ? { text, truncated: false }
    : { text: `${chars.slice(0, max).join("")}…`, truncated: true };
}

/** Un texto corto de un solo renglón con letras, números y guion bajo; lo demás no sale. */
function token(value: unknown): string | null {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,59}$/.test(value) ? value : null;
}

/**
 * El error de una fila como sale a quien lista. `readSource` dice si quien lista puede leer el
 * mensaje original de la fuente. Todo texto pasa por `scrub` y por el recorte, y de lo guardado
 * se toman solo los campos que se conocen.
 */
export function publicRunError(row: RunRow, readSource: boolean): RunErrorDto | null {
  if (row.errorCode === null) return null;
  const stored: Record<string, unknown> =
    typeof row.error === "object" && row.error !== null && !Array.isArray(row.error)
      ? (row.error as Record<string, unknown>)
      : {};
  const message =
    typeof stored.message === "string"
      ? clip(scrub(stored.message), RUN_ERROR_TEXT_MAX).text
      : null;
  const original = typeof stored.sourceMessage === "string" ? stored.sourceMessage : null;
  const source = readSource && original !== null ? clip(scrub(original), RUN_ERROR_TEXT_MAX) : null;
  return {
    code: row.errorCode,
    errorClass: token(row.errorClass),
    reason: token(stored.reason),
    limit: token(stored.limit),
    message,
    sourceMessage: source?.text ?? null,
    sourceMessageTruncated: source?.truncated ?? false,
  };
}

/** Lista las ejecuciones que quien pide puede ver, con los filtros dados, de a una página. */
export async function listQueryRuns(
  deps: { db: Database },
  actor: Actor,
  workspaceId: string,
  filter: RunHistoryFilter,
): Promise<RunHistoryDto> {
  const workspace = { type: "workspace" as const, workspaceId };
  const queries = { type: "query" as const, workspaceId };
  const seesAll = can(actor, "audit.view", workspace);
  // Sin `audit.view`, solo ve las propias, y para eso tiene que poder editar consultas.
  if (!seesAll) assertCan(actor, "query.edit", queries);
  if (!seesAll && filter.userId !== undefined && filter.userId !== actor.userId) {
    throw new AppError("forbidden", "Not allowed: other people's query runs", {
      details: { reason: "history_other_people" },
    });
  }
  const owner = seesAll ? filter.userId : actor.userId;

  const limit = Math.min(
    Math.max(filter.limit ?? RUN_HISTORY_DEFAULT_PAGE, 1),
    RUN_HISTORY_MAX_PAGE,
  );
  const conditions: (SQL | undefined)[] = [eq(queryRun.workspaceId, workspaceId)];
  if (owner !== undefined) conditions.push(eq(queryRun.userId, owner));
  if (filter.datasetId !== undefined) conditions.push(eq(queryRun.datasetId, filter.datasetId));
  if (filter.connectionId !== undefined) {
    conditions.push(eq(queryRun.connectionId, filter.connectionId));
  }
  if (filter.status !== undefined) conditions.push(eq(queryRun.status, filter.status));
  if (filter.origin !== undefined) conditions.push(eq(queryRun.origin, filter.origin));
  if (filter.from !== undefined) conditions.push(gte(queryRun.createdAt, filter.from));
  if (filter.to !== undefined) conditions.push(lt(queryRun.createdAt, filter.to));
  if (filter.after !== undefined) {
    // Comparación de fila: sigue el orden de la lista y no pierde a las que empatan en la hora.
    // El texto del cursor entra con sus microsegundos, sin pasar por un `Date`.
    conditions.push(
      sql`(${queryRun.createdAt}, ${queryRun.id}) < (${filter.after.at}::timestamptz, ${filter.after.id}::uuid)`,
    );
  }

  const found = await deps.db
    .select({
      run: queryRun,
      cursorAt: sql<string>`to_char(${queryRun.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      userName: user.name,
    })
    .from(queryRun)
    .leftJoin(user, eq(user.id, queryRun.userId))
    .where(and(...conditions))
    .orderBy(desc(queryRun.createdAt), desc(queryRun.id))
    .limit(limit + 1);
  const shown = found.slice(0, limit);
  const last = shown[shown.length - 1];

  // El mensaje original de la fuente: solo el de las ejecuciones propias, y por cada conexión se
  // pregunta una vez si hoy se ve entera.
  const mayEdit = can(actor, "query.edit", queries);
  const whole = new Map<string, Promise<boolean>>();
  const seesWhole = (connectionId: string): Promise<boolean> => {
    let known = whole.get(connectionId);
    if (known === undefined) {
      known = connectionAccess(deps.db, actor, { workspaceId, connectionId }).then(
        (found) => !found.governed || found.full,
        // Si no se puede saber, no se muestra.
        () => false,
      );
      whole.set(connectionId, known);
    }
    return known;
  };

  // Las cifras de lo que leyó la fuente: por cada dataset (o, sin dataset, por cada conexión) se
  // pregunta una vez si quien lista recibe hoy todas las filas. Si no se puede saber, no.
  const heldOn = new Map<string, Promise<boolean>>();
  const rowsHeld = (run: RunRow): Promise<boolean> => {
    const { datasetId, connectionId } = run;
    if (datasetId !== null) {
      let known = heldOn.get(datasetId);
      if (known === undefined) {
        known = datasetAccessDecision(deps.db, actor, { workspaceId, datasetId }).then(
          rowsHeldBack,
          () => true,
        );
        heldOn.set(datasetId, known);
      }
      return known;
    }
    if (connectionId === null) return Promise.resolve(true);
    return seesWhole(connectionId).then((sees) => !sees);
  };

  const runs: RunHistoryItemDto[] = [];
  for (const { run, userName } of shown) {
    const readSource =
      run.error !== null &&
      mayEdit &&
      run.userId === actor.userId &&
      run.connectionId !== null &&
      (await seesWhole(run.connectionId));
    const own = run.userId === actor.userId;
    // Solo se pregunta si la fila trae alguna cifra que haya que decidir.
    const read = run.bytesRead !== null;
    const received =
      !own && (run.rowCount !== null || run.resultBytes !== null || run.truncatedBy !== null);
    const held = (read || received) && (await rowsHeld(run));
    const theirs = held && !own;
    runs.push({
      id: run.id,
      at: run.createdAt.toISOString(),
      user:
        run.userId === null
          ? null
          : { id: run.userId, name: seesAll || run.userId === actor.userId ? userName : null },
      origin: run.origin,
      status: run.status,
      fromCache: run.fromCache,
      connectionId: run.connectionId,
      datasetId: run.datasetId,
      datasetVersion: run.datasetVersion,
      durationMs: run.durationMs,
      rowCount: theirs ? null : run.rowCount,
      truncatedBy: theirs ? null : run.truncatedBy,
      resultBytes: theirs ? null : run.resultBytes,
      bytesRead: held ? null : run.bytesRead,
      sizesWithheld: held,
      readUnconfirmed: run.readUnconfirmed,
      error: publicRunError(run, readSource),
    });
  }
  const cursor =
    found.length > limit && last !== undefined ? { at: last.cursorAt, id: last.run.id } : null;
  return {
    runs,
    next: cursor === null ? null : encodeAuditCursor(cursor),
    scope: seesAll ? "all" : "own",
  };
}

/** El cursor de una dirección. Uno mal formado, cortado o inventado es un error de validación. */
export function readRunCursor(text: string): RunCursor {
  const cursor = parseAuditCursor(text);
  if (cursor === null) {
    throw new AppError("validation_failed", "The request is not valid", {
      details: { reason: "invalid_cursor" },
    });
  }
  return cursor;
}

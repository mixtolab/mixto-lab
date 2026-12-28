/**
 * La copia guardada de un dataset (F4 tarea 3, ADR 0269): de qué salió, si todavía vale y cómo se
 * lee. No abre ninguna fuente ni decide acceso: el motor (`query-run.ts`) pregunta aquí si hay una
 * copia que leer y, si la hay, la lee con los mismos límites y la misma decisión de acceso que
 * cualquier consulta.
 *
 * Una copia vale solo si salió de la versión que se va a correr y del estado de hoy de su conexión
 * (ADR 0237). Se compara la huella de lo que la produjo, no una marca que alguien tenga que
 * acordarse de apagar: publicar otra versión, cambiar a dónde apunta la conexión o la zona horaria
 * del espacio (si la consulta la usa) la deja fuera sin que nadie avise. Volver a lo de antes la
 * deja valer otra vez, porque es la misma.
 */
import { createHash } from "node:crypto";
import type { JsonValue } from "@mixto/connectors";
import { AppError, materializationColumnsDocument, uuidv7 } from "@mixto/core";
import { type DatabaseExecutor, dataset, datasetCopy, datasetSaved } from "@mixto/db";
import type { SavedDatasetsOwner } from "@mixto/platform";
import type { CompiledQuery, ParsedTemplate } from "@mixto/query";
import { and, eq } from "drizzle-orm";
import { stable } from "./query-cache";

/** El lugar del almacén donde viven las copias de un espacio. */
export const savedPlaceOf = (workspaceId: string): SavedDatasetsOwner => ({
  workspaceId,
  savedDatasets: true,
});

/** El nombre de la tabla de una copia. Sale de su número: cada refresco escribe una tabla nueva. */
export const copyTableOf = (copyId: string): string => `c_${copyId.replaceAll("-", "")}`;

export const newCopyId = (): string => uuidv7();

/** Lo que hace falta de una copia para leerla y para decir de cuándo es. */
export interface SavedCopy {
  readonly id: string;
  readonly columns: readonly string[];
  readonly positionColumn: string;
  readonly readAt: Date;
  /** Cada cuánto se espera que esté al día; `null` si no se declaró. */
  readonly expectedSeconds: number | null;
}

/** Lo que hay guardado para una ejecución. */
export type SavedState =
  /** El dataset se consulta en vivo. */
  | { readonly kind: "live" }
  /** `unavailable`: su dueño pidió no ir a la fuente cuando no hay copia. */
  | { readonly kind: "copy"; readonly copy: SavedCopy; readonly unavailable: boolean }
  /** Está en modo guardado y ninguna copia vale. */
  | { readonly kind: "none"; readonly unavailable: boolean };

/** Lo que le impide a una consulta guardarse. Vacío: se puede. */
export interface CopyBlockers {
  /** Sus parámetros: cada valor daría otro resultado, y la copia es uno solo. */
  readonly parameters: string[];
  /** Las variables de quien mira que nombra: la copia es la misma para todos. */
  readonly variables: string[];
}

/** Revisa lo que nombra la consulta. Lo que cambia por persona se filtra con políticas de fila. */
export function copyBlockers(
  parameters: readonly { name: string }[],
  template: Pick<ParsedTemplate, "contextVariables">,
): CopyBlockers {
  return {
    parameters: parameters.map((parameter) => parameter.name),
    variables: [...template.contextVariables].filter((name) => name.startsWith("user.")).sort(),
  };
}

export function savedBlockedError(blockers: CopyBlockers): AppError {
  return new AppError("validation_failed", "This query cannot be saved as a copy", {
    details: { reason: "saved_not_possible", ...blockers },
  });
}

/**
 * Las variables de contexto que entran en la huella: las del espacio. El reloj no, porque una copia
 * es de cuando se leyó; y las de la persona no pueden estar (`copyBlockers`).
 */
export function copyContext(context: JsonValue): Record<string, JsonValue> {
  if (context === null || typeof context !== "object" || Array.isArray(context)) return {};
  return Object.fromEntries(
    Object.entries(context as Record<string, JsonValue>).filter(([name]) => name !== "now"),
  );
}

/** La huella de lo que produce una copia: la conexión como está, la versión y el contexto. */
export function copyFingerprint(source: {
  connectionId: string;
  connectionStamp: string;
  versionId: string;
  context: Record<string, JsonValue>;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "saved-copy/v1",
        source.connectionId,
        source.connectionStamp,
        source.versionId,
        stable(source.context),
      ]),
      "utf8",
    )
    .digest("hex");
}

/** Si la copia pasó de la frescura que se espera de ella. */
export function isLate(copy: Pick<SavedCopy, "readAt" | "expectedSeconds">, now: Date): boolean {
  if (copy.expectedSeconds === null) return false;
  return now.getTime() - copy.readAt.getTime() > copy.expectedSeconds * 1000;
}

/**
 * Qué hay guardado para correr esta versión de un dataset. `avoid` son las copias que esta misma
 * ejecución ya buscó en el almacén y no encontró.
 */
export async function savedStateOf(
  db: DatabaseExecutor,
  run: {
    workspaceId: string;
    datasetId: string;
    connectionId: string;
    versionId: string;
    context: JsonValue;
    /** El estado de hoy de la conexión (`currentConnectionStamp`). Solo se pide si hay copia. */
    connectionStamp: () => Promise<string | null>;
  },
  avoid: ReadonlySet<string>,
): Promise<SavedState> {
  const [row] = await db
    .select({
      enabled: datasetSaved.enabled,
      fallback: datasetSaved.fallback,
      expectedSeconds: datasetSaved.expectedSeconds,
      copyId: datasetCopy.id,
      fingerprint: datasetCopy.fingerprint,
      columns: datasetCopy.columns,
      positionColumn: datasetCopy.positionColumn,
      readAt: datasetCopy.readAt,
    })
    .from(datasetSaved)
    .innerJoin(dataset, eq(dataset.id, datasetSaved.datasetId))
    .leftJoin(datasetCopy, eq(datasetCopy.id, datasetSaved.copyId))
    .where(
      and(eq(datasetSaved.datasetId, run.datasetId), eq(datasetSaved.workspaceId, run.workspaceId)),
    );
  if (row === undefined || !row.enabled) return { kind: "live" };
  const unavailable = row.fallback === "unavailable";
  const none = { kind: "none", unavailable } as const;
  if (
    row.copyId === null ||
    row.fingerprint === null ||
    row.positionColumn === null ||
    row.readAt === null ||
    avoid.has(row.copyId)
  ) {
    return none;
  }
  const stamp = await run.connectionStamp();
  if (
    stamp === null ||
    row.fingerprint !==
      copyFingerprint({
        connectionId: run.connectionId,
        connectionStamp: stamp,
        versionId: run.versionId,
        context: copyContext(run.context),
      })
  ) {
    return none;
  }
  const { columns } = materializationColumnsDocument.parse(row.columns).value;
  return {
    kind: "copy",
    unavailable,
    copy: {
      id: row.copyId,
      columns: columns.map((column) => column.name),
      positionColumn: row.positionColumn,
      readAt: row.readAt,
      expectedSeconds: row.expectedSeconds,
    },
  };
}

/**
 * Las filas de una copia, sin orden, para leerlas dentro de otra consulta (ADR 0272). Todos los
 * nombres salen de lo que se guardó al copiar, nunca del texto del dataset.
 */
export function copyRows(copy: SavedCopy, quote: (name: string) => string): CompiledQuery {
  const columns = copy.columns.map(quote).join(", ");
  return { sql: `select ${columns} from ${quote(copyTableOf(copy.id))}`, params: [] };
}

/** La consulta que lee una copia entera, en el orden en que la entregó la fuente. */
export function copyStatement(copy: SavedCopy, quote: (name: string) => string): CompiledQuery {
  const { sql, params } = copyRows(copy, quote);
  return { sql: `${sql} order by ${quote(copy.positionColumn)}`, params };
}

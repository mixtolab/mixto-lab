/**
 * Las cuentas de la pantalla que marca la clase de cada columna de un dataset (ADR 0273), sin
 * nada de pantalla: qué filas se muestran, qué cambió, qué se manda y qué hay que avisar antes de
 * guardar. Así se prueban sin navegador.
 */
import {
  type ColumnClass,
  DATASET_COLUMN_NAME_MAX_LENGTH,
  DATASET_MAX_COLUMN_CLASSES,
  type DatasetColumnType,
  isAccessColumnName,
  UNNAMED_COLUMN_PREFIX,
} from "@mixto/core";
import type { ColumnClassesInput, DatasetAccessDto } from "./data-access-api";

/**
 * De dónde sale una fila de la lista:
 * - `published`: la trae la versión publicada, que es la que leen las páginas y los agentes.
 * - `draft`: está en el borrador de quien mira y no en la versión publicada.
 * - `stored`: tiene clase guardada y no está en ninguna de las dos.
 * - `added`: la agregó por su nombre quien mira, y todavía no se guarda.
 */
export type ColumnOrigin = "published" | "draft" | "stored" | "added";

export interface AccessRow {
  name: string;
  /** El tipo, si se conoce. Una columna nombrada a mano no lo tiene. */
  type: DatasetColumnType | null;
  label: string | null;
  origin: ColumnOrigin;
  /** Cuántas columnas del resultado llevan este nombre. La clase vale para todas (ADR 0032). */
  times: number;
  /**
   * El nombre pudo cambiar al guardar las columnas: la fuente lo entregó vacío o demasiado largo
   * y el dataset le puso otro. La política busca el nombre que entrega la fuente, así que una
   * clase sobre este nombre puede no calzar.
   */
  adjusted: boolean;
  /** La clase guardada. */
  stored: ColumnClass;
  /** La clase elegida en pantalla. */
  chosen: ColumnClass;
}

export interface KnownColumn {
  name: string;
  type: DatasetColumnType;
  label: string | null;
}

export interface AccessFormState {
  sheet: DatasetAccessDto;
  /** Las columnas del borrador de quien mira, como las tiene el editor. */
  draftColumns: readonly KnownColumn[];
  /** Los nombres que se agregaron a mano, en el orden en que se agregaron. */
  added: readonly string[];
  /** Lo elegido en pantalla, por nombre. Lo que no está aquí sigue como está guardado. */
  choices: ReadonlyMap<string, ColumnClass>;
}

/**
 * Lo que alguien eligió en la pantalla y todavía no guarda, con la última ficha que leyó. Lo lleva
 * el editor del dataset y no la pestaña, para que salir de ella no lo pierda.
 */
export interface AccessDraft {
  /** La última ficha leída; `null` hasta que llega la primera. */
  sheet: DatasetAccessDto | null;
  /** Los nombres que se agregaron a mano, en el orden en que se agregaron. */
  added: readonly string[];
  /** Lo elegido en pantalla, por nombre. Lo que no está aquí sigue como está guardado. */
  choices: ReadonlyMap<string, ColumnClass>;
  /**
   * Hay un guardado en camino. También es del editor: quien sale de la pestaña y vuelve antes de
   * que termine lo encuentra guardando, y no puede elegir ni guardar otra vez encima.
   */
  saving: boolean;
}

/** Nada leído ni elegido: así parte el editor. */
export const EMPTY_ACCESS_DRAFT: AccessDraft = {
  sheet: null,
  added: [],
  choices: new Map(),
  saving: false,
};

/** ¿Pudo este nombre salir de un ajuste al guardar las columnas? Depende de su lugar. */
const mayBeAdjusted = (name: string, position: number): boolean =>
  name === `${UNNAMED_COLUMN_PREFIX}${position + 1}` ||
  name.length >= DATASET_COLUMN_NAME_MAX_LENGTH;

/**
 * Las filas de la lista, sin repetir nombre: primero las de la versión publicada en su orden,
 * después las que solo están en el borrador, las que tienen clase guardada y no están en ninguna,
 * y al final las agregadas a mano.
 */
export function accessRows(state: AccessFormState): AccessRow[] {
  const stored = new Map<string, ColumnClass>(
    state.sheet.columns.map((rule) => [rule.column, rule.class]),
  );
  const rows = new Map<string, AccessRow>();
  const see = (column: KnownColumn, position: number, origin: "published" | "draft") => {
    const found = rows.get(column.name);
    if (found !== undefined) {
      // La misma columna en el borrador no es otra fila; un nombre repetido en el mismo
      // resultado sí cuenta.
      if (found.origin === origin) {
        found.times += 1;
        found.adjusted ||= mayBeAdjusted(column.name, position);
      }
      return;
    }
    rows.set(column.name, {
      name: column.name,
      type: column.type,
      label: column.label,
      origin,
      times: 1,
      adjusted: mayBeAdjusted(column.name, position),
      stored: stored.get(column.name) ?? "normal",
      chosen: "normal",
    });
  };
  (state.sheet.published?.columns ?? []).forEach((column, i) => {
    see(column, i, "published");
  });
  state.draftColumns.forEach((column, i) => {
    see(column, i, "draft");
  });
  const name = (column: string, origin: "stored" | "added") => {
    if (rows.has(column)) return;
    rows.set(column, {
      name: column,
      type: null,
      label: null,
      origin,
      times: 1,
      adjusted: false,
      stored: stored.get(column) ?? "normal",
      chosen: "normal",
    });
  };
  for (const rule of state.sheet.columns) name(rule.column, "stored");
  for (const column of state.added) name(column, "added");
  for (const row of rows.values()) row.chosen = state.choices.get(row.name) ?? row.stored;
  return [...rows.values()];
}

/** Las filas cuya clase elegida no es la guardada. */
export const changedRows = (rows: readonly AccessRow[]): AccessRow[] =>
  rows.filter((row) => row.chosen !== row.stored);

/**
 * Cuántas columnas tienen elegida una clase que no es la guardada: lo que se perdería al salir sin
 * guardar. Sin ficha leída no hay nada elegido. Cuenta lo mismo que la pantalla dice sin guardar.
 */
export function unsavedClasses(draft: AccessDraft, draftColumns: readonly KnownColumn[]): number {
  if (draft.sheet === null) return 0;
  const rows = accessRows({
    sheet: draft.sheet,
    draftColumns,
    added: draft.added,
    choices: draft.choices,
  });
  return changedRows(rows).length;
}

/** Lo que se manda: todas las columnas que quedan con clase. */
export const classesToSave = (rows: readonly AccessRow[]): ColumnClassesInput["columns"] =>
  rows
    .filter((row) => row.chosen !== "normal")
    .map((row) => ({ column: row.name, class: row.chosen }));

/** ¿Caben las clases elegidas en el tope de un dataset? */
export const fitsClassLimit = (rows: readonly AccessRow[]): boolean =>
  classesToSave(rows).length <= DATASET_MAX_COLUMN_CLASSES;

/**
 * Las columnas con clase guardada que la versión publicada no trae. Mientras sigan marcadas, esa
 * versión no entrega nada a nadie (ADR 0032, regla 6). Vacío si no hay versión publicada o no se
 * sabe qué columnas trae.
 */
export function brokenColumns(sheet: DatasetAccessDto, rows: readonly AccessRow[]): string[] {
  if (!sheet.published?.columns) return [];
  return rows
    .filter((row) => row.stored !== "normal" && row.origin !== "published")
    .map((row) => row.name);
}

/** Lo que hay que decir antes de guardar. */
export interface SaveConfirmation {
  /**
   * Este guardado pone la primera política de la conexión: desde ahí, el SQL libre contra ella y
   * publicar, mover o borrar sus datasets queda para quien ve todo lo protegido.
   */
  firstProtection: boolean;
  /**
   * Las columnas que se marcan ahora y de las que no se puede confirmar que la versión publicada
   * las traiga con ese nombre. Si alguna falta, esa versión deja de entregar datos.
   */
  unconfirmed: string[];
}

/** Lo que este guardado pide confirmar, o `null` si se guarda sin preguntar. */
export function confirmationOf(
  sheet: DatasetAccessDto,
  rows: readonly AccessRow[],
): SaveConfirmation | null {
  // Sin conexión (lee de otros datasets) no hay SQL libre que cerrar: no hay primera protección.
  const firstProtection =
    sheet.connection !== null && !sheet.connection.governed && classesToSave(rows).length > 0;
  // Sin versión publicada nadie lee el dataset todavía: no hay nada que pueda dejar de entregar.
  const unconfirmed =
    sheet.published === null
      ? []
      : rows
          .filter(
            (row) =>
              row.stored === "normal" &&
              row.chosen !== "normal" &&
              (row.origin !== "published" || row.adjusted),
          )
          .map((row) => row.name);
  return firstProtection || unconfirmed.length > 0 ? { firstProtection, unconfirmed } : null;
}

export type AddedName =
  | { ok: true; name: string }
  | { ok: false; problem: "empty" | "invalid" | "exists" };

/**
 * El nombre que alguien escribió para agregar una columna a la lista. Se le quitan los espacios
 * de los bordes: una columna que de verdad los lleva aparece en la lista sin escribirla.
 */
export function addedName(rows: readonly AccessRow[], typed: string): AddedName {
  const name = typed.trim();
  if (name === "") return { ok: false, problem: "empty" };
  if (!isAccessColumnName(name)) return { ok: false, problem: "invalid" };
  if (rows.some((row) => row.name === name)) return { ok: false, problem: "exists" };
  return { ok: true, name };
}

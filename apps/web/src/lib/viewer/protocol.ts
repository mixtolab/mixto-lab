/**
 * Cómo pide los datos el visor y cómo los recibe (ADR 0166). Es el contrato que la ruta de datos en
 * lote (tarea 8) cumple del lado del servidor.
 *
 * Petición: `POST /api/w/[slug]/pages/[pageId]/data` con un `WidgetDataRequest` en JSON. Nunca
 * lleva enlaces, filtros ni columnas: el servidor lee el enlace de cada widget de la versión
 * publicada que la petición nombra.
 *
 * Respuesta: `200` con `application/x-ndjson`, una `WidgetDataPart` en JSON por línea, en
 * cualquier orden y cada una cuando está lista. Una línea vacía mantiene viva la respuesta.
 *
 * Lo escriben el navegador y el servidor. No usa Zod: el navegador no lo carga.
 */
import type { WidgetData, WidgetResult } from "@mixto/widgets";

export const DATA_PROTOCOL = 1;
export const DATA_CONTENT_TYPE = "application/x-ndjson";

export interface WidgetDataRequest {
  readonly protocol: typeof DATA_PROTOCOL;
  /** La versión publicada que el visor está dibujando. */
  readonly versionId: string;
  /**
   * El valor de cada variable de la página, con la forma de su `default` en el documento (ADR
   * 0178). El servidor lo revisa de nuevo contra la versión publicada: no confía en él.
   */
  readonly variables: Readonly<Record<string, unknown>>;
  /** Los widgets que piden datos, sin repetir. */
  readonly widgets: readonly string[];
}

/** La clase de un error de la fuente (`SOURCE_ERROR_CLASSES` de `@mixto/connectors`). */
export const DATA_SOURCE_CLASSES = [
  "configuration",
  "authentication",
  "permission",
  "syntax",
  "limit_exceeded",
  "timeout",
  "unavailable",
] as const;
export type DataSourceClass = (typeof DATA_SOURCE_CLASSES)[number];

/**
 * Por qué no se pudo calcular, cuando decirlo le sirve a quien mira: el resultado pasa el tope de
 * filas, de tamaño o de memoria de la instalación, y volver a intentar no lo cambia; o el dataset
 * solo se consulta guardado y no tiene una copia que valga (ADR 0269); o las tablas de un modelo no
 * se pueden leer en un mismo lugar sin guardarlas (ADR 0272).
 */
export const DATA_ERROR_CAUSES = [
  "too_much_data",
  "saved_copy_missing",
  "needs_saved_copy",
] as const;
export type DataErrorCause = (typeof DATA_ERROR_CAUSES)[number];

/** Las causas de una forma sin calcular que la persona lee con su propio texto (ADR 0226). */
export const DATA_SHAPE_CAUSES = [
  "source_cannot_group",
  "query_order_not_kept",
  "formula_not_in_source",
  "invalid_formula",
  "source_changed",
] as const;
export type DataShapeCause = (typeof DATA_SHAPE_CAUSES)[number];

/** Una fórmula del widget, escrita como en el editor (ADR 0274). */
export interface WidgetFormula {
  readonly field: string;
  readonly text: string;
}

/** What a connection that gives agents only summaries left out of one result (ADR 0271). */
export interface WithheldFromAgent {
  /** Groups with too few rows behind them. */
  readonly groups: number;
  /** Figures that come empty because their column has too few values in the group. */
  readonly values: number;
  /** The row of the rest is not given: it would add up the missing groups. */
  readonly rest: boolean;
}

export type WidgetDataPart =
  /**
   * El resultado de un widget. Sin filas en la forma principal, el visor dice «sin datos». Con
   * `truncated` en alguna forma, lo dice junto a lo que dibuja. Con `stale`, es un resultado
   * anterior: puede venir otra parte del mismo widget después, y la última manda. También lo lleva
   * la copia de un dataset guardado que pasó de la frescura que se espera de ella (ADR 0269).
   */
  | {
      readonly widget: string;
      readonly status: "ok";
      readonly data: WidgetData;
      readonly stale?: boolean | undefined;
      /** The oldest moment these data were read from their source, ISO 8601 (ADR 0296). */
      readonly asOf?: string | undefined;
      /** Lo que la cifra de un modelo tiene de particular (ADR 0246): solo los códigos. */
      readonly notices?: readonly string[] | undefined;
      /** Las fórmulas que usa, si quien armó la página deja verlas. */
      readonly formulas?: readonly WidgetFormula[] | undefined;
      /** Las variables sin nada elegido que dejan vacía una fórmula, por su nombre. */
      readonly emptyVariables?: readonly string[] | undefined;
      /**
       * Only when an agent reads the page (ADR 0300), and only in the results that miss something:
       * `main`, or the name of an additional one. The browser never gets it.
       */
      readonly withheld?:
        | {
            readonly main?: WithheldFromAgent | undefined;
            readonly extra: Readonly<Record<string, WithheldFromAgent>>;
          }
        | undefined;
    }
  /**
   * No se pudo. `code` es el de `AppError`; `sourceClass`, si falló la fuente; `cause`, arriba;
   * `shapeCause`, si la tabla no cabe y la causa tiene texto propio.
   */
  | {
      readonly widget: string;
      readonly status: "error";
      readonly code: string;
      readonly sourceClass?: DataSourceClass | undefined;
      readonly cause?: DataErrorCause | undefined;
      readonly shapeCause?: DataShapeCause | undefined;
    }
  /** Quien mira no puede ver los datos de este widget. */
  | { readonly widget: string; readonly status: "forbidden" };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isTextList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const isFormulaList = (value: unknown): value is WidgetFormula[] =>
  Array.isArray(value) &&
  value.every(
    (one) => isRecord(one) && typeof one.field === "string" && typeof one.text === "string",
  );

function isResult(value: unknown): value is WidgetResult {
  if (!isRecord(value)) return false;
  const { columns, rows, slots, restRow, rowsBeforeLimit, truncated } = value;
  return (
    Array.isArray(columns) &&
    columns.every((c) => isRecord(c) && typeof c.name === "string" && typeof c.type === "string") &&
    Array.isArray(rows) &&
    rows.every((row) => Array.isArray(row)) &&
    isRecord(slots) &&
    Object.values(slots).every(isTextList) &&
    (restRow === null || typeof restRow === "number") &&
    typeof rowsBeforeLimit === "number" &&
    typeof truncated === "boolean"
  );
}

function isData(value: unknown): value is WidgetData {
  return (
    isRecord(value) &&
    isResult(value.main) &&
    isRecord(value.extra) &&
    Object.values(value.extra).every(isResult)
  );
}

/** Una línea de la respuesta, o `null` si no es una parte bien formada. */
export function parsePart(line: string): WidgetDataPart | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.widget !== "string") return null;
  const { widget } = value;
  if (value.status === "forbidden") return { widget, status: "forbidden" };
  if (value.status === "error" && typeof value.code === "string") {
    const sourceClass = DATA_SOURCE_CLASSES.find((c) => c === value.sourceClass);
    const shapeCause = DATA_SHAPE_CAUSES.find((c) => c === value.shapeCause);
    const cause = DATA_ERROR_CAUSES.find((c) => c === value.cause);
    return {
      widget,
      status: "error",
      code: value.code,
      ...(sourceClass ? { sourceClass } : {}),
      ...(cause ? { cause } : {}),
      ...(shapeCause ? { shapeCause } : {}),
    };
  }
  if (value.status === "ok" && isData(value.data)) {
    const { notices, formulas, emptyVariables, asOf } = value;
    return {
      widget,
      status: "ok",
      data: value.data,
      stale: value.stale === true,
      ...(typeof asOf === "string" && !Number.isNaN(Date.parse(asOf)) ? { asOf } : {}),
      ...(isTextList(notices) ? { notices } : {}),
      ...(isFormulaList(formulas) ? { formulas } : {}),
      ...(isTextList(emptyVariables) ? { emptyVariables } : {}),
    };
  }
  return null;
}

/** La línea de una parte, con su salto. */
export const encodePart = (part: WidgetDataPart): string => `${JSON.stringify(part)}\n`;

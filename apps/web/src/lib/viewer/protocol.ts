/**
 * How the viewer asks for data and how it receives it (ADR 0166). It is the contract the batch data
 * route (task 8) fulfills on the server side.
 *
 * Request: `POST /api/w/[slug]/pages/[pageId]/data` with a `WidgetDataRequest` in JSON. It never
 * carries links, filters or columns: the server reads each widget's link from the published version
 * the request names.
 *
 * Response: `200` with `application/x-ndjson`, one `WidgetDataPart` in JSON per line, in any order
 * and each one when it is ready. An empty line keeps the response alive.
 *
 * The browser and the server write it. It does not use Zod: the browser does not load it.
 */
import type { WidgetData, WidgetResult } from "@mixto/widgets";

export const DATA_PROTOCOL = 1;
export const DATA_CONTENT_TYPE = "application/x-ndjson";

export interface WidgetDataRequest {
  readonly protocol: typeof DATA_PROTOCOL;
  /** The published version the viewer is drawing. */
  readonly versionId: string;
  /**
   * The value of each page variable, with the shape of its `default` in the document (ADR 0178).
   * The server checks it again against the published version: it does not trust it.
   */
  readonly variables: Readonly<Record<string, unknown>>;
  /** The widgets that ask for data, without repeating. */
  readonly widgets: readonly string[];
}

/** The class of a source error (`SOURCE_ERROR_CLASSES` from `@mixto/connectors`). */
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
 * Why it could not be calculated, when saying it helps whoever looks: the result goes past the
 * installation's cap of rows, size or memory, and retrying does not change it; or the dataset is
 * only queried saved and has no copy that counts (ADR 0269); or the tables of a model cannot be
 * read in one place without saving them (ADR 0272); or it asks for a field that is no longer there,
 * or that whoever looks cannot see, which are not told apart (ADR 0358). Of a model: the days chosen
 * take only a part of one of the periods its data come by, its data do not have the detail that is
 * asked for, or it cannot answer what was asked for some other reason.
 */
export const DATA_ERROR_CAUSES = [
  "too_much_data",
  "saved_copy_missing",
  "needs_saved_copy",
  "nothing_kept",
  "missing_field",
  "period_split",
  "detail_not_available",
  "model_cannot_answer",
] as const;
export type DataErrorCause = (typeof DATA_ERROR_CAUSES)[number];

/** What the data that cannot be split come by, with `period_split`. */
export const SPLIT_PERIODS = ["week", "month", "quarter", "year"] as const;
export type SplitPeriod = (typeof SPLIT_PERIODS)[number];

/** The causes of an uncalculated shape that the person reads with its own text (ADR 0226). */
export const DATA_SHAPE_CAUSES = [
  "source_cannot_group",
  "query_order_not_kept",
  "formula_not_in_source",
  "invalid_formula",
  "source_changed",
] as const;
export type DataShapeCause = (typeof DATA_SHAPE_CAUSES)[number];

/** Why a figure that looks only at a set goes empty, said with its own text (ADR 0430). */
export const SET_NOTICES = ["set_not_available", "set_too_large"] as const;

/** A widget formula, written as in the editor (ADR 0274). */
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
   * The result of a widget. Without rows in the main shape, the viewer says «sin datos». With
   * `truncated` in any shape, it says so next to what it draws. With `stale`, it is an earlier
   * result: another part of the same widget can come afterwards, and the last one rules. The copy
   * of a saved dataset that went past the freshness expected of it also carries it (ADR 0269).
   */
  | {
      readonly widget: string;
      readonly status: "ok";
      readonly data: WidgetData;
      readonly stale?: boolean | undefined;
      /** The oldest moment these data were read from their source, ISO 8601 (ADR 0296). */
      readonly asOf?: string | undefined;
      /** What a model's figure has that is particular (ADR 0246): only the codes. */
      readonly notices?: readonly string[] | undefined;
      /**
       * The day of each photo its figures were read from, if they are of one day and not of each date
       * it is cut by (ADR 0464).
       */
      readonly photos?: readonly string[] | undefined;
      /** The figures with a place left empty because a value was missing, by the name of their column. */
      readonly emptyFigures?: readonly string[] | undefined;
      /** The formulas it uses, if whoever built the page lets them be seen. */
      readonly formulas?: readonly WidgetFormula[] | undefined;
      /** The variables with nothing chosen that leave a formula empty, by their name. */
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
   * It could not be done. `code` is that of `AppError`; `sourceClass`, if the source failed;
   * `cause`, above; `shapeCause`, if the table does not fit and the cause has its own text.
   */
  | {
      readonly widget: string;
      readonly status: "error";
      readonly code: string;
      readonly sourceClass?: DataSourceClass | undefined;
      readonly cause?: DataErrorCause | undefined;
      /**
       * With `missing_field`, which one. Only whoever edits the page gets it: the door of the
       * published page does not name what it does not show.
       */
      readonly field?: string | undefined;
      /** With `period_split`, what each of its periods is. */
      readonly period?: SplitPeriod | undefined;
      readonly shapeCause?: DataShapeCause | undefined;
    }
  /** Whoever looks cannot see this widget's data. */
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
    Object.values(value.extra).every(isResult) &&
    (value.wholes === undefined ||
      (isRecord(value.wholes) &&
        Object.values(value.wholes).every((whole) => whole === null || isResult(whole))))
  );
}

/** A line of the response, or `null` if it is not a well-formed part. */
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
    const period = SPLIT_PERIODS.find((p) => p === value.period);
    return {
      widget,
      status: "error",
      code: value.code,
      ...(sourceClass ? { sourceClass } : {}),
      ...(cause ? { cause } : {}),
      ...(typeof value.field === "string" ? { field: value.field } : {}),
      ...(period ? { period } : {}),
      ...(shapeCause ? { shapeCause } : {}),
    };
  }
  if (value.status === "ok" && isData(value.data)) {
    const { notices, photos, emptyFigures, formulas, emptyVariables, asOf } = value;
    return {
      widget,
      status: "ok",
      data: value.data,
      stale: value.stale === true,
      ...(typeof asOf === "string" && !Number.isNaN(Date.parse(asOf)) ? { asOf } : {}),
      ...(isTextList(notices) ? { notices } : {}),
      ...(isTextList(photos) ? { photos } : {}),
      ...(isTextList(emptyFigures) ? { emptyFigures } : {}),
      ...(isFormulaList(formulas) ? { formulas } : {}),
      ...(isTextList(emptyVariables) ? { emptyVariables } : {}),
    };
  }
  return null;
}

/** The line of a part, with its newline. */
export const encodePart = (part: WidgetDataPart): string => `${JSON.stringify(part)}\n`;

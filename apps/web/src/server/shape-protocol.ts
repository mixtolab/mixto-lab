/**
 * Lo que viaja entre la entrada de formas y su hilo (ADR 0175). Solo datos que se copian bien:
 * ningún error ni función cruza al hilo, y los errores del motor vuelven como `ShapeFailure`.
 */
import type { CommonValue } from "@mixto/connectors";
import type { ErrorCode, Page } from "@mixto/core";
import type {
  CalendarAlignment,
  DateRange,
  PackedRows,
  PeriodAlignment,
  QueryResult,
  ShapeContext,
  ShapedResult,
  ShapeRequest,
} from "@mixto/query";
import type { PageFacts, WidgetDataCheck, WidgetDataTask } from "./page-references";

export interface ShapeJob {
  readonly input: Pick<QueryResult, "columns" | "rows" | "truncated">;
  /** Nombre de quien pide cada forma → la forma, en el orden en que se entregan. */
  readonly shapes: readonly (readonly [string, ShapeRequest])[];
  readonly context: ShapeContext;
  /** Las formas que además se comparan (ADR 0264). `input` es su resultado actual. */
  readonly compare?: CompareJob | undefined;
}

/** De dónde sale el plan de una comparación: el hilo lo arma, porque una función no cruza. */
export type ComparePlanSpec =
  | {
      readonly kind: "shift";
      readonly alignment: Exclude<PeriodAlignment, { kind: "calendar" }>;
      readonly current: DateRange;
    }
  | {
      readonly kind: "calendar";
      /** El calendario de la regla, ya leído con los permisos de quien pide. */
      readonly calendar: CalendarAlignment;
      readonly current: DateRange;
    };

/** Cómo se compara una forma. `path` es la ruta de `compare` en el documento. */
export type CompareTask =
  | { readonly kind: "measure"; readonly field: string; readonly path: string }
  | {
      readonly kind: "period";
      readonly plan: ComparePlanSpec;
      /** Cuál de `CompareJob.others` es su otro período; `null` si el plan no pide nada. */
      readonly other: number | null;
      readonly path: string;
      readonly rangeColumn: string | null;
    };

export interface CompareJob {
  /** Las columnas del dataset que son medidas. */
  readonly datasetMeasures: ReadonlySet<string>;
  /** Nombre de quien pide la forma → cómo se compara. */
  readonly tasks: ReadonlyMap<string, CompareTask>;
  /** El resultado de cada otro período que piden las tareas. */
  readonly others: readonly ShapeJob["input"][];
}

/** Lo alineado de una comparación: el resultado actual viaja aparte, como el de cualquier forma. */
export interface AlignedComparison {
  /** Las columnas que se comparan. */
  readonly measures: readonly string[];
  /** Por cada fila del resultado, en su orden, el valor con que se compara cada una de `measures`. */
  readonly values: readonly (readonly CommonValue[])[];
}

/**
 * Lo que el hilo recibe en cada tramo de un pedido de formas: las filas en una tabla por columnas
 * (`packRows`, ADR 0189), cuyo búfer llega transferido y el hilo desprende al terminar el tramo.
 */
export interface PackedShapeJob extends Omit<ShapeJob, "input" | "compare"> {
  readonly kind: "packed";
  readonly input: PackedRows;
  readonly compare?:
    | (Omit<CompareJob, "others"> & { readonly others: readonly PackedRows[] })
    | undefined;
}

/** Un `AppError` del motor, sin su clase: no sobrevive a la copia entre hilos. */
export interface ShapeFailure {
  readonly code: ErrorCode;
  readonly message: string;
  readonly details: Readonly<Record<string, unknown>>;
}

/** Cómo le fue a la comparación de una forma que sí salió. */
export type ComparedPart =
  | { readonly ok: true; readonly aligned: AlignedComparison }
  | { readonly ok: false; readonly error: ShapeFailure };

export type ShapePart =
  | {
      readonly name: string;
      readonly ok: true;
      readonly result: ShapedResult;
      /** Solo en las formas que se comparan. */
      readonly compared?: ComparedPart | undefined;
    }
  | {
      readonly name: string;
      readonly ok: false;
      readonly error: ShapeFailure;
      /** El error es del pedido entero (no de esta forma): el hilo no sigue con las demás. */
      readonly fatal?: true;
    };

/**
 * La revisión de los datos de una página antes de publicarla (ADR 0177). No lleva filas: la página,
 * lo que la base sabe de lo que nombra (las columnas de sus datasets) y los widgets que faltan.
 */
export interface ReviewJob {
  readonly kind: "review";
  readonly page: Page;
  readonly facts: PageFacts;
  readonly widgets: readonly WidgetDataTask[];
}

export interface ReviewPart {
  readonly index: number;
  readonly check: WidgetDataCheck;
}

export function isReviewJob(value: unknown): value is ReviewJob {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "review" &&
    "page" in value &&
    "facts" in value &&
    "widgets" in value &&
    Array.isArray(value.widgets)
  );
}

export function isReviewPart(value: unknown): value is ReviewPart {
  return typeof value === "object" && value !== null && "index" in value && "check" in value;
}

export function isShapeJob(value: unknown): value is ShapeJob {
  return (
    typeof value === "object" &&
    value !== null &&
    "input" in value &&
    "shapes" in value &&
    "context" in value &&
    Array.isArray(value.shapes)
  );
}

export function isPackedShapeJob(value: unknown): value is PackedShapeJob {
  return (
    isShapeJob(value) &&
    "kind" in value &&
    value.kind === "packed" &&
    typeof value.input === "object" &&
    value.input !== null &&
    "buffer" in value.input &&
    value.input.buffer instanceof ArrayBuffer
  );
}

export function isShapePart(value: unknown): value is ShapePart {
  return typeof value === "object" && value !== null && "name" in value && "ok" in value;
}

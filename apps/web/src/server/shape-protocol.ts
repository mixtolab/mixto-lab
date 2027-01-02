/**
 * What travels between the shape entry and its thread (ADR 0175). Only data that copies well: no
 * error or function crosses to the thread, and the engine errors come back as `ShapeFailure`.
 */
import type { CommonValue } from "@mixto/connectors";
import type { ComparisonUnit, ErrorCode, Page } from "@mixto/core";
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
  /** Name of whoever asks for each shape → the shape, in the order in which they are delivered. */
  readonly shapes: readonly (readonly [string, ShapeRequest])[];
  readonly context: ShapeContext;
  /** The shapes that are also compared (ADR 0264). `input` is their current result. */
  readonly compare?: CompareJob | undefined;
}

/**
 * Where the plan of a comparison comes from: the thread builds it, because a function does not
 * cross.
 */
export type ComparePlanSpec = {
  readonly unit?: ComparisonUnit | undefined;
  readonly current: DateRange;
  /** Up to the same point (ADR 0312): the last current day that is compared. */
  readonly until?: string | undefined;
} & (
  | {
      readonly kind: "shift";
      readonly alignment: Exclude<PeriodAlignment, { kind: "calendar" }>;
    }
  | {
      readonly kind: "calendar";
      /** The calendar of the rule, already read with the permissions of whoever asks. */
      readonly calendar: CalendarAlignment;
    }
);

/** How a shape is compared. `path` is the path of `compare` in the document. */
export type CompareTask =
  | { readonly kind: "measure"; readonly field: string; readonly path: string }
  | {
      readonly kind: "period";
      readonly plan: ComparePlanSpec;
      /** Which of `CompareJob.others` is its other period; `null` if the plan asks for nothing. */
      readonly other: number | null;
      readonly path: string;
      readonly rangeColumn: string | null;
    }
  | {
      /**
       * Two results the source already summarized (ADR 0312): they are not shaped again, only
       * paired. The rows of the current one are the `input` of the job.
       */
      readonly kind: "shaped";
      /** The shape both come from: the one of the job only lets the rows through. */
      readonly request: ShapeRequest;
      readonly current: ShapedHead;
      readonly against:
        | { readonly kind: "measure"; readonly field: string }
        | {
            readonly kind: "period";
            readonly plan: ComparePlanSpec;
            /** Which of `CompareJob.others` has its rows; `null` if the plan asks for nothing. */
            readonly other: { readonly at: number; readonly head: ShapedHead } | null;
          };
      readonly path: string;
      readonly rangeColumn: string | null;
    };

/** A shaped result without its rows, which travel in a table. */
export type ShapedHead = Omit<ShapedResult, "rows">;

export interface CompareJob {
  /** The dataset columns that are measures. */
  readonly datasetMeasures: ReadonlySet<string>;
  /** Name of whoever asks for the shape → how it is compared. */
  readonly tasks: ReadonlyMap<string, CompareTask>;
  /** The result of each other period the tasks ask for. */
  readonly others: readonly ShapeJob["input"][];
}

/** What was aligned of a comparison: the current result travels apart, like that of any shape. */
export interface AlignedComparison {
  /** The columns that are compared. */
  readonly measures: readonly string[];
  /** For each row of the result, in its order, the value each of `measures` is compared with. */
  readonly values: readonly (readonly CommonValue[])[];
  /** Whether all of the other period is in some row (`WidgetComparison.complete`). */
  readonly complete?: boolean | undefined;
  /** Only between two results of the source: the rows of the other one that were paired. */
  readonly paired?: readonly number[] | undefined;
}

/**
 * What the thread receives on each slice of a shape request: the rows in a column table
 * (`packRows`, ADR 0189), whose buffer arrives transferred and the thread detaches on finishing the
 * slice.
 */
export interface PackedShapeJob extends Omit<ShapeJob, "input" | "compare"> {
  readonly kind: "packed";
  readonly input: PackedRows;
  readonly compare?:
    | (Omit<CompareJob, "others"> & { readonly others: readonly PackedRows[] })
    | undefined;
}

/** An engine `AppError`, without its class: it does not survive the copy between threads. */
export interface ShapeFailure {
  readonly code: ErrorCode;
  readonly message: string;
  readonly details: Readonly<Record<string, unknown>>;
}

/** How the comparison of a shape that did come out went. */
export type ComparedPart =
  | { readonly ok: true; readonly aligned: AlignedComparison }
  | { readonly ok: false; readonly error: ShapeFailure };

export type ShapePart =
  | {
      readonly name: string;
      readonly ok: true;
      readonly result: ShapedResult;
      /** Only in the shapes that are compared. */
      readonly compared?: ComparedPart | undefined;
    }
  | {
      readonly name: string;
      readonly ok: false;
      readonly error: ShapeFailure;
      /**
       * The error is of the whole request (not of this shape): the thread does not go on with the
       * others.
       */
      readonly fatal?: true;
    };

/**
 * The review of the data of a page before publishing it (ADR 0177). It carries no rows: the page,
 * what the database knows of what it names (the columns of its datasets) and the widgets that are
 * missing.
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

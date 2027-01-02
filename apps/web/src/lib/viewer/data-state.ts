/** Where each widget with data is at, and from that which D5 state is shown (ADR 0166). */
import type { WidgetData } from "@mixto/widgets";
import type { DataFailure } from "./data-source";
import type {
  DataErrorCause,
  DataShapeCause,
  DataSourceClass,
  SplitPeriod,
  WidgetDataPart,
  WidgetFormula,
} from "./protocol";

/** What is said of the figures next to the widget. */
interface DataRemarks {
  /** The notices of the figures, by their code. */
  readonly notices?: readonly string[] | undefined;
  /** The days of the photos they were read from (ADR 0464). */
  readonly photos?: readonly string[] | undefined;
  /** The columns left empty somewhere because a value was missing. */
  readonly emptyFigures?: readonly string[] | undefined;
  readonly formulas?: readonly WidgetFormula[] | undefined;
  readonly emptyVariables?: readonly string[] | undefined;
}

/** Only those that come. */
const remarksOf = ({
  notices,
  photos,
  emptyFigures,
  formulas,
  emptyVariables,
}: DataRemarks): DataRemarks => ({
  ...(notices === undefined ? {} : { notices }),
  ...(photos === undefined ? {} : { photos }),
  ...(emptyFigures === undefined ? {} : { emptyFigures }),
  ...(formulas === undefined ? {} : { formulas }),
  ...(emptyVariables === undefined ? {} : { emptyVariables }),
});

export type WidgetDataState =
  | { readonly kind: "loading" }
  | ({
      readonly kind: "ready";
      readonly data: WidgetData;
      readonly stale: boolean;
      /** When its data were read from their source; absent if unknown (ADR 0296). */
      readonly asOf?: string;
    } & DataRemarks)
  | {
      readonly kind: "error";
      readonly reason: DataFailure | DataErrorCause | DataShapeCause | "source" | "internal";
      readonly sourceClass: DataSourceClass | null;
      /** With `missing_field`, which one, if whoever looks edits the page. */
      readonly field?: string;
      /** With `period_split`, what each of its periods is. */
      readonly period?: SplitPeriod;
    }
  | { readonly kind: "forbidden" };

export type PageDataState = Readonly<Record<string, WidgetDataState>>;

const LOADING: WidgetDataState = { kind: "loading" };

/** The `ids` widgets loading. What there was of them is replaced. */
export function startLoading(state: PageDataState, ids: readonly string[]): PageDataState {
  return { ...state, ...Object.fromEntries(ids.map((id) => [id, LOADING])) };
}

function fromPart(part: WidgetDataPart): WidgetDataState {
  if (part.status === "forbidden") return { kind: "forbidden" };
  if (part.status === "ok") {
    return {
      kind: "ready",
      data: part.data,
      stale: part.stale === true,
      ...(part.asOf === undefined ? {} : { asOf: part.asOf }),
      ...remarksOf(part),
    };
  }
  return {
    kind: "error",
    reason: part.sourceClass ? "source" : (part.shapeCause ?? part.cause ?? "internal"),
    sourceClass: part.sourceClass ?? null,
    ...(part.field === undefined ? {} : { field: part.field }),
    ...(part.period === undefined ? {} : { period: part.period }),
  };
}

/** A part that arrives. A part of a widget that was not asked is ignored. The last one rules. */
export function applyPart(
  state: PageDataState,
  requested: ReadonlySet<string>,
  part: WidgetDataPart,
): PageDataState {
  if (!requested.has(part.widget)) return state;
  return { ...state, [part.widget]: fromPart(part) };
}

/**
 * The response ended. What was asked and is still loading is left in error (or without permission);
 * what only had the previous result (`stale`) stays with it, which goes on being shown as out of
 * date.
 */
export function finishLoading(
  state: PageDataState,
  requested: ReadonlySet<string>,
  failure: DataFailure | null,
): PageDataState {
  const next: Record<string, WidgetDataState> = { ...state };
  for (const id of requested) {
    if (next[id]?.kind !== "loading") continue;
    next[id] =
      failure === "forbidden"
        ? { kind: "forbidden" }
        : { kind: "error", reason: failure ?? "missing", sourceClass: null };
  }
  return next;
}

/** What is shown of a widget with data. `data` goes only if there is something to draw. */
export interface DataView extends DataRemarks {
  /** The D5 state that takes the widget's place, or `null` if it is drawn. */
  readonly instead: "loading" | "empty" | "error" | "forbidden" | null;
  /** The states that accompany the data. */
  readonly beside: readonly ("truncated" | "stale")[];
  readonly data: WidgetData | null;
}

export function dataView(state: WidgetDataState | undefined): DataView {
  const only = (instead: DataView["instead"]): DataView => ({ instead, beside: [], data: null });
  if (!state || state.kind === "loading") return only("loading");
  if (state.kind !== "ready") return only(state.kind);
  const results = [state.data.main, ...Object.values(state.data.extra)];
  const beside: ("truncated" | "stale")[] = [];
  if (results.some((r) => r.truncated)) beside.push("truncated");
  if (state.stale) beside.push("stale");
  const said = remarksOf(state);
  if (state.data.main.rows.length === 0) return { instead: "empty", beside, ...said, data: null };
  return { instead: null, beside, ...said, data: state.data };
}

/** En qué va cada widget con datos, y de ahí qué estado de D5 se muestra (ADR 0166). */
import type { WidgetData } from "@mixto/widgets";
import type { DataFailure } from "./data-source";
import type {
  DataErrorCause,
  DataShapeCause,
  DataSourceClass,
  WidgetDataPart,
  WidgetFormula,
} from "./protocol";

/** Lo que se dice de las cifras junto al widget. */
interface DataRemarks {
  /** Los avisos de las cifras, por su código. */
  readonly notices?: readonly string[] | undefined;
  readonly formulas?: readonly WidgetFormula[] | undefined;
  readonly emptyVariables?: readonly string[] | undefined;
}

/** Solo las que vienen. */
const remarksOf = ({ notices, formulas, emptyVariables }: DataRemarks): DataRemarks => ({
  ...(notices === undefined ? {} : { notices }),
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
    }
  | { readonly kind: "forbidden" };

export type PageDataState = Readonly<Record<string, WidgetDataState>>;

const LOADING: WidgetDataState = { kind: "loading" };

/** Los widgets `ids` en carga. Lo que había de ellos se reemplaza. */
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
  };
}

/** Una parte que llega. Una parte de un widget que no se pidió se ignora. La última manda. */
export function applyPart(
  state: PageDataState,
  requested: ReadonlySet<string>,
  part: WidgetDataPart,
): PageDataState {
  if (!requested.has(part.widget)) return state;
  return { ...state, [part.widget]: fromPart(part) };
}

/**
 * La respuesta terminó. Lo pedido que siga en carga queda en error (o sin permiso); lo que solo
 * tenía el resultado anterior (`stale`) se queda con él, que se sigue mostrando como atrasado.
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

/** Lo que se muestra de un widget con datos. `data` va solo si hay algo que dibujar. */
export interface DataView extends DataRemarks {
  /** El estado de D5 que ocupa el lugar del widget, o `null` si se dibuja. */
  readonly instead: "loading" | "empty" | "error" | "forbidden" | null;
  /** Los estados que acompañan al dato. */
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

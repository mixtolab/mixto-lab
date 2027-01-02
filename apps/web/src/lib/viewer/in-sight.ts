/**
 * Which widgets of a page are being drawn (ADR 0459). A container says what of its own is seen by
 * drawing it: what is in a tab that is not open is not there, and its data are not asked for. Nothing
 * here knows which containers exist nor how each one hides what it holds.
 */
import type { PageDataState } from "./data-state";
import type { ViewWidget } from "./model";

/** The cells on the page: `false` while a container has not yet drawn what it holds. */
export type Sights = ReadonlyMap<string, boolean>;

export const NO_SIGHTS: Sights = new Map();

/** A cell is there, or (`null`) it went away. The same map if nothing changes. */
export function withSight(sights: Sights, id: string, drawn: boolean | null): Sights {
  if ((sights.get(id) ?? null) === drawn) return sights;
  const next = new Map(sights);
  if (drawn === null) next.delete(id);
  else next.set(id, drawn);
  return next;
}

type Placed = Pick<ViewWidget, "id" | "parent" | "hasData" | "beside">;

/** The widgets that are drawn, in the order of the page. */
export const widgetsInSight = <Widget extends Pick<ViewWidget, "id">>(
  widgets: readonly Widget[],
  sights: Sights,
): readonly Widget[] => widgets.filter(({ id }) => sights.has(id));

/**
 * Everything that is going to be seen is already there: the cells of the page and what its
 * containers hold. Before that, a page whose data are all in its tabs looks like one without data.
 */
export function allDrawn(widgets: readonly Placed[], sights: Sights): boolean {
  // What a container was lent is drawn in its bar, if it has one.
  const lent = new Set(widgets.flatMap(({ beside }) => beside ?? []));
  return (
    widgets.every(({ id, parent }) => parent !== null || lent.has(id) || sights.has(id)) &&
    [...sights.values()].every((drawn) => drawn)
  );
}

/** Whether the data of these widgets arrived, well or badly. */
export const dataArrived = (
  widgets: readonly Pick<ViewWidget, "id" | "hasData">[],
  data: PageDataState,
): boolean =>
  widgets.every(
    ({ id, hasData }) => !hasData || (data[id] !== undefined && data[id].kind !== "loading"),
  );

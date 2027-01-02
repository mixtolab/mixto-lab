/**
 * Where each widget of a page goes, and taking one out (ADR 0436). A container says its areas in its
 * type or, if whoever builds the page names them, in one of its options: the tabs. Nothing here is written for
 * one container.
 */
import { PAGE_GRID_COLUMNS } from "@mixto/core";
import { type Box, rearranged, SCREENS, type Screen } from "./arrange";
import { isRecord } from "./document";
import { connect, type FilterCatalog, filterControls, filterTargets, reads } from "./filters";
import { isBox, layoutFor, unused } from "./insert-widget";
import type { DocumentObject, EditorWidgetType, LocalizedName } from "./model";

type Dict = Record<string, unknown>;
type Types = readonly EditorWidgetType[];
const record = (value: unknown): Dict => (isRecord(value) ? value : {});
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const widgetsOf = (document: DocumentObject): readonly Dict[] => list(document.widgets).map(record);
const typeIn = (types: Types, widget: Dict) => types.find((one) => one.type === widget.type);

/** An area of a container of the page. */
export interface Area {
  readonly widget: string;
  readonly area: string;
}

export interface NamedArea extends Area {
  /** What its container is called on the page; `null`, like its type. */
  readonly title: string | null;
  readonly type: LocalizedName;
  /** What whoever builds the page called it; `null`, there is only that one. */
  readonly label: string | null;
}

const sameArea = (a: Area | null, b: Area | null) => a?.widget === b?.widget && a?.area === b?.area;

export function areaOf(widget: Readonly<Dict> | null): Area | null {
  const parent = record(record(widget?.layout).parent);
  return typeof parent.widget === "string" && typeof parent.area === "string"
    ? { widget: parent.widget, area: parent.area }
    : null;
}

/** The areas of a container, in their order, each with the name it was given. */
function areasIn(widget: Dict, type: EditorWidgetType | undefined) {
  if (type?.areas) return type.areas.map((area) => ({ area, label: null }));
  const from = type?.areasFrom;
  if (!from) return [];
  return list(record(widget.options)[from.option]).flatMap((one) => {
    const { [from.key]: area, [from.label]: label } = record(one);
    return typeof area === "string"
      ? [{ area, label: typeof label === "string" ? label : area }]
      : [];
  });
}

const isContainer = (type: EditorWidgetType | undefined) =>
  type !== undefined && (Boolean(type.areas) || Boolean(type.areasFrom));

/**
 * The areas a widget can go in, besides the page. A container goes in none, and a bar of controls is only
 * for them.
 */
export function areasFor(document: DocumentObject, id: string, types: Types): readonly NamedArea[] {
  const widgets = widgetsOf(document);
  const own = widgets.find((one) => one.id === id);
  const type = own && typeIn(types, own);
  if (own === undefined || isContainer(type)) return [];
  return widgets.flatMap((one) => {
    const container = typeIn(types, one);
    if (container === undefined) return [];
    if (container.category === "controls" && type?.category !== "controls") return [];
    return areasIn(one, container).map(({ area, label }) => ({
      widget: String(one.id),
      area,
      title: typeof one.title === "string" && one.title !== "" ? one.title : null,
      type: container.name,
      label,
    }));
  });
}

/** The widget in that area, or on the page, after what there already is. */
export function moveTo(
  document: DocumentObject,
  id: string,
  place: Area | null,
  types: Types,
): DocumentObject {
  const widgets = widgetsOf(document);
  const own = widgets.find((one) => one.id === id);
  const type = own && typeIn(types, own);
  if (!own || !type || sameArea(areaOf(own), place)) return document;
  // Opening room may narrow the ones beside it, and where it was the ones under it come up.
  const next = structuredClone(rearranged(document, id, () => null));
  const others = widgetsOf(next).filter((one) => one.id !== id);
  const inside = place === null ? null : { widget: place.widget, area: place.area };
  const layout = layoutFor(others, type, inside, types);
  return {
    ...next,
    widgets: list(next.widgets).map((one) =>
      record(one).id === id ? { ...record(one), layout: keepingSize(own, layout) } : one,
    ),
  };
}

/** Of a row it has for itself it only takes what it measured. */
function keepingSize(widget: Dict, layout: ReturnType<typeof layoutFor>) {
  const before = record(widget.layout);
  const boxOf = (screen: "phone" | "tablet" | "desktop") => {
    const [old, box] = [record(before[screen]), layout[screen]];
    if (box.x !== 0 || typeof old.w !== "number" || typeof old.h !== "number") return box;
    return { ...box, w: Math.min(box.w, old.w), h: old.h };
  };
  return {
    ...layout,
    phone: boxOf("phone"),
    tablet: boxOf("tablet"),
    desktop: boxOf("desktop"),
  };
}

/** Each one of a list with what identifies it, which is not seen: a new one gets its own. */
export function identified(
  items: readonly Readonly<Dict>[],
  key: string,
  base: string,
): readonly Readonly<Dict>[] {
  const taken = new Set(items.map((one) => String(one[key] ?? "")));
  return items.map((one) => {
    if (typeof one[key] === "string") return one;
    // It is stored with the first letter of its name: taking it from there would leave that letter.
    const name = unused(base, taken);
    taken.add(name);
    return { [key]: name, ...one };
  });
}

/**
 * The areas that whoever builds the page names, as they were left written: each one gets its own
 * identifier, which the page does not show. What was in one that is gone goes to the one before it.
 */
export function setAreas(
  document: DocumentObject,
  id: string,
  next: readonly Readonly<Dict>[],
  types: Types,
): DocumentObject {
  const own = widgetsOf(document).find((one) => one.id === id);
  const type = own && typeIn(types, own);
  const from = type?.areasFrom;
  if (!own || !from) return document;
  const items = identified(next, from.key, from.option);
  const before = areasIn(own, type).map(({ area }) => area);
  const left = new Set(items.map((one) => String(record(one)[from.key])));
  const written: DocumentObject = {
    ...document,
    widgets: list(document.widgets).map((one) =>
      record(one).id === id
        ? { ...record(one), options: { ...record(record(one).options), [from.option]: items } }
        : one,
    ),
  };
  return before.reduce((page, area, at) => {
    if (left.has(area)) return page;
    const near = before.slice(0, at).findLast((one) => left.has(one)) ?? [...left][0];
    const place = near === undefined ? null : { widget: id, area: near };
    return widgetsOf(page)
      .filter((one) => sameArea(areaOf(one), { widget: id, area }))
      .reduce((all, one) => moveTo(all, String(one.id), place, types), page);
  }, written);
}

// ── Taking one out ─────────────────────────────────────────────────────────────────────

/** Whether a piece of the document names that dataset or that model of the page. */
function names(node: unknown, key: "dataset" | "model", alias: string): boolean {
  if (node === null || typeof node !== "object") return false;
  return Object.entries(node).some(
    ([name, value]) => (name === key && value === alias) || names(value, key, alias),
  );
}

/** What it was the only one to use: a page is not asked for data nobody sees. */
function withoutLeftovers(document: DocumentObject, gone: Dict): DocumentObject {
  const { datasets, models, ...rest } = document;
  const kept = (declared: unknown, key: "dataset" | "model") =>
    Object.fromEntries(
      Object.entries(record(declared)).filter(
        ([alias]) => !names(gone, key, alias) || names(rest, key, alias),
      ),
    );
  return {
    ...document,
    ...(datasets === undefined ? {} : { datasets: kept(datasets, "dataset") }),
    ...(models === undefined ? {} : { models: kept(models, "model") }),
  };
}

/** The variables it wrote that nobody else writes or reads, with whoever returned them to their value. */
export function withoutItsVariables(document: DocumentObject, gone: Dict): DocumentObject {
  const writes = (widget: Dict) =>
    list(widget.interactions).flatMap((one) => {
      const { action, variable } = record(one);
      return action === "set_variable" && typeof variable === "string" ? [variable] : [];
    });
  const others = new Set(widgetsOf(document).flatMap(writes));
  const { variables, ...rest } = document;
  const idle = new Set(writes(gone).filter((one) => !others.has(one) && !reads(rest, one)));
  if (idle.size === 0) return document;
  return {
    ...document,
    variables: Object.fromEntries(
      Object.entries(record(variables)).filter(([name]) => !idle.has(name)),
    ),
    widgets: widgetsOf(document).map((widget) => {
      if (!list(widget.interactions).some((one) => record(one).action === "clear_variables")) {
        return widget;
      }
      const interactions = list(widget.interactions).flatMap((one) => {
        const { variables: cleared, ...action } = record(one);
        if (action.action !== "clear_variables") return [one];
        const left = list(cleared).filter((name) => !idle.has(String(name)));
        return left.length === 0 ? [] : [{ ...action, variables: left }];
      });
      if (interactions.length > 0) return { ...widget, interactions };
      const { interactions: _none, ...silent } = widget;
      return silent;
    }),
  };
}

/** The container gone, what it held stays where it was, one area under the other. */
function releasing(document: DocumentObject, container: Dict, types: Types): DocumentObject {
  const id = String(container.id);
  const areas = areasIn(container, typeIn(types, container)).map(({ area }) =>
    widgetsOf(document).filter((one) => sameArea(areaOf(one), { widget: id, area })),
  );
  const held = new Set(areas.flat().map((one) => one.id));
  // A page that is being written as text may have one without its box: it stays as it was.
  const boxIn = (widget: Dict, screen: Screen): Box | null => {
    const box = record(widget.layout)[screen];
    return isBox(box) ? box : null;
  };
  /** From which row of the container each one starts, and how many rows they take between all. */
  const rowsIn = (screen: Screen) => {
    const from = new Map<unknown, number>();
    let rows = 0;
    for (const area of areas) {
      let end = 0;
      for (const one of area) {
        const box = boxIn(one, screen);
        if (box === null) continue;
        from.set(one.id, rows + box.y);
        end = Math.max(end, box.y + box.h);
      }
      rows += end;
    }
    return { from, rows };
  };
  // In its place there is what it held, as wide as the page. The rest makes room for it, or comes up.
  const open = rearranged(document, id, (own, _, screen) => {
    const { rows } = rowsIn(screen);
    return rows === 0 ? null : new Map([[own, { x: 0, y: own.y, w: PAGE_GRID_COLUMNS, h: rows }]]);
  });
  const place = areaOf(container);
  const now = widgetsOf(open).find((one) => one.id === id) ?? container;
  return {
    ...open,
    widgets: widgetsOf(open).map((one) => {
      if (!held.has(one.id)) return one;
      const { parent: _, ...layout } = record(one.layout);
      for (const screen of SCREENS) {
        const box = boxIn(one, screen);
        const from = rowsIn(screen).from.get(one.id) ?? 0;
        if (box !== null) layout[screen] = { ...box, y: (boxIn(now, screen)?.y ?? 0) + from };
      }
      return { ...one, layout: place === null ? layout : { ...layout, parent: place } };
    }),
  };
}

/**
 * The page without that widget. What it held stays on the page; what only it filtered stops being
 * filtered: a value nobody can change any more would be a filter that is not seen.
 */
export function removeWidget(
  document: DocumentObject,
  id: string,
  types: Types,
  catalog: FilterCatalog,
): DocumentObject {
  const gone = widgetsOf(document).find((one) => one.id === id);
  if (gone === undefined) return document;
  const control = filterControls(document).find((one) => one.id === id);
  const alone =
    control !== undefined &&
    !filterControls(document).some((one) => one.id !== id && one.variable === control.variable);
  let next = document;
  if (control !== undefined && alone) {
    for (const target of filterTargets(document, control, catalog)) {
      if (target.on) next = connect(next, id, target.id, false, catalog) ?? next;
    }
  }
  next = isContainer(typeIn(types, gone))
    ? releasing(next, gone, types)
    : rearranged(next, id, () => null);
  next = { ...next, widgets: widgetsOf(next).filter((one) => one.id !== id) };
  return withoutLeftovers(withoutItsVariables(next, gone), gone);
}

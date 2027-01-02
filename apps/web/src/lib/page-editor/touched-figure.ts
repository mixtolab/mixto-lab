/**
 * «Touch a figure and the page draws it» (ADR 0423): which widgets draw the figure that is touched in
 * a row of figures. The truth is in the document, as with the filters (ADR 0325): the row writes a
 * variable of type `field` when it is touched, and whoever draws it has that variable where its
 * figure went. Here that is read, connected and kept up to date while the row changes.
 *
 * No widget type is named: a row is what shows several figures of its data without grouping them,
 * and says which one is touched; whoever draws it groups the same data and shows only one.
 */
import { isRecord, nameFrom } from "./document";
import type { DocumentObject, EditorDataset, EditorSlot, EditorWidgetType } from "./model";

type Dict = Record<string, unknown>;

export interface TouchCatalog {
  readonly types: readonly EditorWidgetType[];
  readonly datasets: readonly EditorDataset[];
}

export interface TouchTarget {
  readonly id: string;
  readonly title: string | null;
  readonly widgetType: string;
  readonly on: boolean;
  /**
   * Why it cannot be ticked. `several`: it already draws more than one figure; `clash`: it calls
   * another calculation by the name of one of the row.
   */
  readonly why: "several" | "clash" | null;
}

const record = (value: unknown): Dict => (isRecord(value) ? value : {});
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const widgetsOf = (document: DocumentObject | null) => list(document?.widgets).map(record);
const typeOf = ({ types }: TouchCatalog, widget: Dict) =>
  types.find((one) => one.type === widget.type);

/** The slot the figures of a type go in: the first one of measures it cannot be without. */
const figureSlot = (type: EditorWidgetType | undefined): EditorSlot | undefined =>
  type?.data?.slots.find((slot) => slot.min > 0 && slot.roles.includes("measure"));

/** What the shape calculates, by its name. */
function calculations(shape: Dict): Map<string, { key: "measures" | "calculated"; one: Dict }> {
  const out = new Map<string, { key: "measures" | "calculated"; one: Dict }>();
  for (const key of ["measures", "calculated"] as const) {
    for (const one of list(shape[key]).map(record)) out.set(String(one.name), { key, one });
  }
  return out;
}

/** Whether a name appears anywhere inside a node. */
const mentions = (node: unknown, name: string): boolean =>
  node === name ||
  (node !== null && typeof node === "object" && Object.values(node).some((c) => mentions(c, name)));

/** The calculations those names need, with the ones each of them is made of. */
function neededFor(shape: Dict, names: readonly string[]): ReturnType<typeof calculations> {
  const all = calculations(shape);
  const out: ReturnType<typeof calculations> = new Map();
  const bring = (name: string) => {
    const found = all.get(name);
    if (!found || out.has(name)) return;
    out.set(name, found);
    const { name: _own, ...made } = found.one;
    if (found.key === "calculated") {
      for (const other of all.keys()) if (other !== name && mentions(made, other)) bring(other);
    }
  };
  names.forEach(bring);
  return out;
}

/** The figures of a row that says which one is touched; `null` if the widget is not one. */
function figuresOf(widget: Dict, catalog: TouchCatalog): readonly string[] | null {
  const type = typeOf(catalog, widget);
  const slot = figureSlot(type);
  if (!slot || !type?.events?.select?.fields || !isRecord(widget.data)) return null;
  const shape = record(widget.data.shape);
  if (list(shape.groupBy).length > 0) return null;
  const known = calculations(shape);
  const names = list(record(widget.data.slots)[slot.name]);
  return names.filter((name): name is string => typeof name === "string" && known.has(name));
}

/** The variable of type `field` a widget writes when one of its figures is touched. */
function writtenBy(document: DocumentObject | null, widget: Dict): string | null {
  for (const one of list(widget.interactions).map(record)) {
    if (one.on !== "select" || one.action !== "set_variable" || one.from !== undefined) continue;
    const name = String(one.variable);
    if (record(record(document?.variables)[name]).type === "field") return name;
  }
  return null;
}

/** What a figure of the row is called in it: its own name or, if it has none, that of its column. */
function nameOf(
  document: DocumentObject | null,
  widget: Dict,
  name: string,
  catalog: TouchCatalog,
): string {
  const slot = figureSlot(typeOf(catalog, widget));
  const data = record(widget.data);
  const at = list(record(data.slots)[slot?.name ?? ""]).indexOf(name);
  for (const { option } of slot?.alongside?.options ?? []) {
    const own = text(record(list(record(widget.options)[option])[at]).label);
    if (own !== null) return own;
  }
  const id = String(record(record(document?.datasets)[String(data.dataset)]).id).toLowerCase();
  const field = calculations(record(data.shape)).get(name)?.one.field;
  const column = catalog.datasets
    .find((one) => one.id === id)
    ?.columns.find((one) => one.name === field);
  return column?.label ?? name;
}

const isVariable = (field: unknown, variable: string) =>
  isRecord(field) && field.kind === "variable" && field.name === variable;

/** The widgets that can draw the figure touched in the row; `null` if the widget is not a row. */
export function touchTargets(
  document: DocumentObject,
  id: string,
  catalog: TouchCatalog,
): readonly TouchTarget[] | null {
  const row = widgetsOf(document).find((one) => one.id === id);
  const figures = row ? figuresOf(row, catalog) : null;
  if (!row || figures === null || figures.length < 2) return null;
  const data = record(row.data);
  const variable = writtenBy(document, row);
  const needed = neededFor(record(data.shape), figures);
  return widgetsOf(document).flatMap((widget): TouchTarget[] => {
    const type = typeOf(catalog, widget);
    const slot = figureSlot(type);
    if (widget.id === id || !slot || !isRecord(widget.data)) return [];
    if (widget.data.dataset !== data.dataset) return [];
    const shape = record(widget.data.shape);
    if (list(shape.groupBy).length === 0) return [];
    const slots = record(widget.data.slots);
    const fields = list(slots[slot.name]);
    const on = variable !== null && fields.some((field) => isVariable(field, variable));
    const drawn = (type?.data?.slots ?? [])
      .filter((one) => one.roles.includes("measure") && !one.roles.includes("dimension"))
      .reduce((count, one) => count + list(slots[one.name]).length, 0);
    const own = calculations(shape);
    const clash = [...needed].some(([name, { one }]) => {
      const mine = own.get(name);
      return mine !== undefined && !same(mine.one, one);
    });
    return [
      {
        id: String(widget.id),
        title: text(widget.title),
        widgetType: String(widget.type),
        on,
        why: on ? null : fields.length !== 1 || drawn > 1 ? "several" : clash ? "clash" : null,
      },
    ];
  });
}

/** Each result a widget asks for: the one it draws and the additional ones. */
const resultsOf = (data: Dict): Dict[] => [data, ...Object.values(record(data.extra)).map(record)];

/** The shape with what those names need, after what it already calculates. */
function bring(result: Dict, from: Dict, names: readonly string[]): void {
  const shape = record(result.shape);
  const own = calculations(shape);
  for (const [name, { key, one }] of neededFor(from, names)) {
    if (!own.has(name)) shape[key] = [...list(shape[key]), structuredClone(one)];
  }
  result.shape = shape;
}

/** Takes out of the shape the calculations of the row that nothing of the result uses anymore. */
function release(result: Dict, names: ReadonlySet<string>): void {
  const shape = record(result.shape);
  const used = (name: string) => {
    const { measures, calculated, ...rest } = shape;
    const others = [...list(measures), ...list(calculated)].filter(
      (one) => record(one).name !== name,
    );
    return [result.slots, result.compare, rest, others].some((node) => mentions(node, name));
  };
  // One goes after the ones made with it: it is looked at again while something goes away.
  for (let gone = true; gone; ) {
    gone = false;
    for (const key of ["measures", "calculated"] as const) {
      const before = list(shape[key]);
      const kept = before.filter((one) => {
        const name = String(record(one).name);
        return !names.has(name) || used(name);
      });
      if (kept.length === before.length) continue;
      gone = true;
      if (kept.length > 0) shape[key] = kept;
      else delete shape[key];
    }
  }
}

/**
 * What was only of the figure it drew: what it is called and how it is written. Each one that is
 * chosen brings its own; how it is drawn (its color, its line) stays.
 */
function forgetItsName(widget: Dict, type: EditorWidgetType | undefined, slot: EditorSlot): void {
  const options = record(widget.options);
  delete options.format;
  delete options.decimals;
  const series = (type?.panel?.series ?? []).filter((one) => one.slot === slot.name);
  const byPlace = new Set([
    ...(slot.alongside?.options ?? []).map(({ option }) => option),
    ...series.flatMap((one) => one.options.map(({ option }) => option)),
  ]);
  const texts = new Set(
    series
      .flatMap((one) => one.options)
      .filter(({ control }) => control.kind === "values" && control.item.kind === "text")
      .map(({ option }) => option),
  );
  for (const option of byPlace) {
    const [first, ...others] = list(options[option]);
    if (isRecord(first)) {
      const { label: _label, format: _format, decimals: _decimals, ...rest } = first;
      options[option] = [rest, ...others];
    } else if (texts.has(option) && first !== undefined) {
      if (others.length > 0) options[option] = ["", ...others];
      else delete options[option];
    }
  }
}

const freeName = (taken: Dict, base: string): string => {
  for (let n = 1; ; n += 1) {
    const name = n === 1 ? base : `${base}_${n}`;
    if (!Object.hasOwn(taken, name)) return name;
  }
};

/**
 * The page with that widget drawing the figure touched in the row, or only the one it starts with.
 * `label` is what whoever reads the page sees as the name of the choice.
 */
export function drawTouched(
  document: DocumentObject,
  id: string,
  target: string,
  on: boolean,
  label: string,
  catalog: TouchCatalog,
): DocumentObject {
  const found = touchTargets(document, id, catalog)?.find((one) => one.id === target);
  if (!found || found.on === on || (on && found.why !== null)) return document;
  const next = structuredClone(document);
  const widgets = widgetsOf(next);
  const row = widgets.find((one) => one.id === id);
  const drawer = widgets.find((one) => one.id === target);
  const slot = drawer && figureSlot(typeOf(catalog, drawer));
  const figures = row && figuresOf(row, catalog);
  if (!row || !drawer || !slot || !figures) return document;
  const variables = record(next.variables);
  next.variables = variables;
  const written = writtenBy(next, row);
  const data = record(drawer.data);
  const draws = list(record(data.slots)[slot.name])[0];

  if (on) {
    const variable = written ?? freeName(variables, nameFrom(label, "figure"));
    if (written === null) {
      variables[variable] = {
        type: "field",
        label,
        // What it was drawing is still what is seen on opening the page.
        default: typeof draws === "string" && figures.includes(draws) ? draws : figures[0],
        choices: figures.map((field) => ({ field, label: nameOf(next, row, field, catalog) })),
      };
      row.interactions = [
        ...list(row.interactions),
        { on: "select", action: "set_variable", variable },
      ];
    }
    for (const result of resultsOf(data)) {
      const slots = record(result.slots);
      const names = Object.keys(slots).filter((name) => list(slots[name]).includes(draws));
      if (names.length === 0) continue;
      bring(result, record(record(row.data).shape), figures);
      for (const name of names) {
        slots[name] = list(slots[name]).map((field) =>
          field === draws ? { kind: "variable", name: variable } : field,
        );
      }
      // The order goes by what is drawn.
      const shape = record(result.shape);
      if (Array.isArray(shape.sort)) {
        shape.sort = shape.sort.map((one) =>
          record(one).field === draws
            ? { ...record(one), field: { kind: "variable", name: variable } }
            : one,
        );
      }
      // What it drew is still calculated only if it is one of those that can be chosen.
      if (!figures.includes(String(draws))) release(result, new Set([String(draws)]));
    }
    forgetItsName(drawer, typeOf(catalog, drawer), slot);
    return next;
  }

  if (written === null) return document;
  const starts = String(record(variables[written]).default);
  const back = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(back);
    if (!isRecord(node)) return node;
    if (isVariable(node, written)) return starts;
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, back(value)]));
  };
  for (const result of resultsOf(data)) {
    result.slots = back(result.slots);
    const shape = record(result.shape);
    if (shape.sort !== undefined) shape.sort = back(shape.sort);
    release(result, new Set(neededFor(record(record(row.data).shape), figures).keys()));
  }
  // The variable goes away with its last reader, and with it what the row did when touched.
  const readers = widgets.filter((one) => one.id !== id);
  if (!readers.some((one) => mentions(one, written))) {
    delete variables[written];
    const kept = list(row.interactions).filter((one) => record(one).variable !== written);
    if (kept.length > 0) row.interactions = kept;
    else delete row.interactions;
  }
  return next;
}

/**
 * The document `next` with the figures that can be chosen, and what the widgets that draw them
 * calculate, as its rows were left. It goes over every change of the editor, wherever it is made
 * from, and only looks at the rows that changed since `before`.
 */
export function followTouched(
  before: DocumentObject | null,
  next: DocumentObject,
  catalog: TouchCatalog,
): DocumentObject {
  let out = next;
  for (const { id } of widgetsOf(next)) {
    const now = widgetsOf(out).find((one) => one.id === id);
    const was = widgetsOf(before).find((one) => one.id === id);
    if (!now || !was || same(was, now)) continue;
    const variable = writtenBy(out, now);
    const figures = figuresOf(now, catalog);
    const old = figuresOf(was, catalog);
    if (variable === null || figures === null || old === null || figures.length === 0) continue;
    const named = (document: DocumentObject | null, widget: Dict, names: readonly string[]) =>
      new Map(names.map((name) => [name, nameOf(document, widget, name, catalog)]));
    const [labels, labelsBefore] = [named(out, now, figures), named(before, was, old)];
    const declared = record(record(out.variables)[variable]);
    const choices = list(declared.choices).map(record);
    const offered = new Set(choices.map((one) => one.field));
    const settled = [
      // One the row never had is of whoever wrote it in the code: it stays.
      ...choices
        .filter(({ field }) => labels.has(String(field)) || !labelsBefore.has(String(field)))
        .map((one) => {
          const label = labels.get(String(one.field));
          const renamed = label !== undefined && label !== labelsBefore.get(String(one.field));
          return renamed ? { ...one, label } : one;
        }),
      ...figures
        .filter((name) => !offered.has(name) && !labelsBefore.has(name))
        .map((field) => ({ field, label: labels.get(field) })),
    ];
    if (settled.length === 0 || same(settled, choices)) continue;
    if (out === next) out = structuredClone(next);
    const kept = settled.map(({ field }) => String(field));
    record(out.variables)[variable] = {
      ...declared,
      choices: settled,
      default: kept.includes(String(declared.default)) ? declared.default : kept[0],
    };
    const shape = record(record(now.data).shape);
    for (const widget of widgetsOf(out)) {
      if (widget.id === id || !isRecord(widget.data)) continue;
      for (const result of resultsOf(widget.data)) {
        const slots = Object.values(record(result.slots)).flatMap(list);
        if (!slots.some((field) => isVariable(field, variable))) continue;
        bring(result, shape, kept);
        release(result, new Set(old.filter((name) => !kept.includes(name))));
      }
    }
  }
  return out;
}

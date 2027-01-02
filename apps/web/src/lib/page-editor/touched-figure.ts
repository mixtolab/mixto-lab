/**
 * «Touch a figure and the page draws it» (ADR 0423): which widgets draw the figure that is touched in
 * a row of figures. The truth is in the document, as with the filters (ADR 0325): the row writes a
 * variable of type `field` when it is touched, and whoever draws it has that variable where its
 * figure went. Here that is read, connected and kept up to date while the row changes.
 *
 * No widget type is named: a row is what shows several figures of its data without grouping them,
 * and says which one is touched; whoever draws it groups the same data and shows only one. The data may
 * be a table or a data model (ADR 0438).
 */
import { isRecord, nameFrom, toCurrentVersion } from "./document";
import type {
  DocumentObject,
  EditorDataset,
  EditorModel,
  EditorSlot,
  EditorWidgetType,
} from "./model";
import { goTogether, pruneColumns } from "./own-columns";
import { sourceOf } from "./place-field";

type Dict = Record<string, unknown>;

export interface TouchCatalog {
  readonly types: readonly EditorWidgetType[];
  readonly datasets: readonly EditorDataset[];
  readonly models: readonly EditorModel[];
}

export interface TouchTarget {
  readonly id: string;
  readonly title: string | null;
  readonly widgetType: string;
  readonly on: boolean;
  /**
   * Why it cannot be ticked. `several`: it already draws more than one figure; `clash`: it calls
   * another calculation by the name of one of the row; `apart`: nothing joins one of the figures
   * (`figure`) with what it is cut by.
   */
  readonly why: "several" | "clash" | "apart" | null;
  readonly figure?: string;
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

/** What a widget reads and what it asks of it: a dataset, with its shape, or a model, with its question. */
const askedBy = (widget: Dict): Dict | null =>
  isRecord(widget.modelData) ? widget.modelData : isRecord(widget.data) ? widget.data : null;
/** What is asked to a model names its measures, which the model calculates. */
const isQuestion = (result: Dict): boolean => result.model !== undefined;
const sameSource = (a: Dict, b: Dict) => a.model === b.model && a.dataset === b.dataset;
const cutsOf = (result: Dict): readonly unknown[] =>
  isQuestion(result) ? list(result.by) : list(record(result.shape).groupBy);

/** What a result calculates, by its name. Of a measure of a model, only what the widget says of it. */
function calculations(result: Dict): Map<string, { key: "measures" | "calculated"; one: Dict }> {
  const out = new Map<string, { key: "measures" | "calculated"; one: Dict }>();
  if (isQuestion(result)) {
    const columns = record(result.columns);
    for (const name of list(result.measures).map(String)) {
      const own = Object.hasOwn(columns, name) ? { own: columns[name] } : {};
      out.set(name, { key: "measures", one: { name, ...own } });
    }
    return out;
  }
  const shape = record(result.shape);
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
function neededFor(result: Dict, names: readonly string[]): ReturnType<typeof calculations> {
  const all = calculations(result);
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
  const asked = askedBy(widget);
  if (!slot || !type?.events?.select?.fields || asked === null) return null;
  if (cutsOf(asked).length > 0) return null;
  const known = calculations(asked);
  const names = list(record(asked.slots)[slot.name]);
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

/**
 * What a figure of the row is called in it: its own name or, if it has none, that of its column or its
 * measure.
 */
function nameOf(
  document: DocumentObject | null,
  widget: Dict,
  name: string,
  catalog: TouchCatalog,
): string {
  const slot = figureSlot(typeOf(catalog, widget));
  const asked = record(askedBy(widget));
  const at = list(record(asked.slots)[slot?.name ?? ""]).indexOf(name);
  for (const { option } of slot?.alongside?.options ?? []) {
    const own = text(record(list(record(widget.options)[option])[at]).label);
    if (own !== null) return own;
  }
  const source = sourceOf(document, widget, catalog);
  if (source?.kind === "model") {
    return source.model.fields.find((one) => one.name === name)?.label ?? name;
  }
  const field = calculations(asked).get(name)?.one.field;
  return source?.dataset.columns.find((one) => one.name === field)?.label ?? name;
}

/** The first of those figures that nothing joins with what the widget is cut by, as a model says it. */
function leftApart(
  document: DocumentObject,
  widget: Dict,
  row: Dict,
  figures: readonly string[],
  catalog: TouchCatalog,
): string | null {
  const [source, rows] = [sourceOf(document, widget, catalog), sourceOf(document, row, catalog)];
  if (source?.kind !== "model" || rows?.kind !== "model") return null;
  const cuts = new Set(cutsOf(record(askedBy(widget))).map((one) => record(one).dimension));
  const by = source.model.fields.filter((one) => cuts.has(one.name));
  const alone = rows.model.fields.find(
    (one) => figures.includes(one.name) && by.some((cut) => !goTogether(source.model, one, cut)),
  );
  return alone === undefined ? null : nameOf(document, row, alone.name, catalog);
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
  const asked = row ? askedBy(row) : null;
  if (!row || asked === null || figures === null || figures.length < 2) return null;
  const variable = writtenBy(document, row);
  const needed = neededFor(asked, figures);
  return widgetsOf(document).flatMap((widget): TouchTarget[] => {
    const type = typeOf(catalog, widget);
    const slot = figureSlot(type);
    const own = askedBy(widget);
    if (widget.id === id || !slot || own === null) return [];
    if (!sameSource(own, asked) || cutsOf(own).length === 0) return [];
    const slots = record(own.slots);
    const fields = list(slots[slot.name]);
    const on = variable !== null && fields.some((field) => isVariable(field, variable));
    const drawn = (type?.data?.slots ?? [])
      .filter((one) => one.roles.includes("measure") && !one.roles.includes("dimension"))
      .reduce((count, one) => count + list(slots[one.name]).length, 0);
    const mine = calculations(own);
    const clash = [...needed].some(([name, { one }]) => {
      const known = mine.get(name);
      return known !== undefined && !same(known.one, one);
    });
    const several = fields.length !== 1 || drawn > 1;
    const figure =
      on || several || clash ? null : leftApart(document, widget, row, figures, catalog);
    return [
      {
        id: String(widget.id),
        title: text(widget.title),
        widgetType: String(widget.type),
        on,
        why: on ? null : several ? "several" : clash ? "clash" : figure === null ? null : "apart",
        ...(figure === null ? {} : { figure }),
      },
    ];
  });
}

/** Each result a widget asks for: the one it draws and the additional ones. */
const resultsOf = (data: Dict): Dict[] => [data, ...Object.values(record(data.extra)).map(record)];

/** The result with what those names need, after what it already calculates. */
function bring(result: Dict, from: Dict, names: readonly string[]): void {
  const own = calculations(result);
  const missing = [...neededFor(from, names)].filter(([name]) => !own.has(name));
  if (isQuestion(result)) {
    result.measures = [...list(result.measures), ...missing.map(([name]) => name)];
    const columns = missing.flatMap(([name, { one }]) =>
      one.own === undefined ? [] : [[name, structuredClone(one.own)] as const],
    );
    if (columns.length > 0) {
      result.columns = { ...record(result.columns), ...Object.fromEntries(columns) };
    }
    return;
  }
  const shape = record(result.shape);
  for (const [, { key, one }] of missing) shape[key] = [...list(shape[key]), structuredClone(one)];
  result.shape = shape;
}

/** Takes out of the result the calculations of the row that nothing of it uses anymore. */
function release(result: Dict, names: ReadonlySet<string>): void {
  if (isQuestion(result)) {
    const used = [result.slots, result.compare, result.sort];
    result.measures = list(result.measures).filter(
      (name) => !names.has(String(name)) || used.some((node) => mentions(node, String(name))),
    );
    pruneColumns(result);
    return;
  }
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
  const data = askedBy(drawer);
  const asked = askedBy(row);
  if (data === null || asked === null) return document;
  // What goes in a slot of a model is said by a variable from today's version on (ADR 0438).
  if (isQuestion(data)) toCurrentVersion(next);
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
      bring(result, asked, figures);
      for (const name of names) {
        slots[name] = list(slots[name]).map((field) =>
          field === draws ? { kind: "variable", name: variable } : field,
        );
      }
      // The order goes by what is drawn.
      const ordered = isQuestion(result) ? result : record(result.shape);
      if (Array.isArray(ordered.sort)) {
        ordered.sort = ordered.sort.map((one) =>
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
    const ordered = isQuestion(result) ? result : record(result.shape);
    if (ordered.sort !== undefined) ordered.sort = back(ordered.sort);
    release(result, new Set(neededFor(asked, figures).keys()));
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
    const asked = record(askedBy(now));
    for (const widget of widgetsOf(out)) {
      const data = askedBy(widget);
      if (widget.id === id || data === null) continue;
      for (const result of resultsOf(data)) {
        const slots = Object.values(record(result.slots)).flatMap(list);
        if (!slots.some((field) => isVariable(field, variable))) continue;
        bring(result, asked, kept);
        release(result, new Set(old.filter((name) => !kept.includes(name))));
      }
    }
  }
  return out;
}

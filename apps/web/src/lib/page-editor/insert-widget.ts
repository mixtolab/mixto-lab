/**
 * Agregar un widget desde la galería: arma su parte del documento a partir de lo que declara su
 * tipo (ADR 0157) y de lo que la persona eligió, sin nombrar ningún tipo. El resultado es texto
 * que se puede seguir editando; quien decide si vale es la validación del servidor.
 */

import {
  type DatasetColumnType,
  FIELD_AGGREGATIONS,
  PAGE_GRID_COLUMNS,
  PAGE_NAME_PATTERN,
  type PageVariableType,
  pageDocument,
} from "@mixto/core";
import type { WrittenNumbers } from "@mixto/core/format";
import { isRecord } from "./document";
import type {
  DocumentObject,
  EditorBox,
  EditorDataset,
  EditorModel,
  EditorParameter,
  EditorSlot,
  EditorWidgetType,
} from "./model";
import { type ModelChoice, modelDataFor } from "./model-widget";
import { starterOptions } from "./starter";

export type Aggregation = (typeof FIELD_AGGREGATIONS)[number];

/** El valor de una opción que se pregunta al agregar. */
export type AskedValue = string | boolean;

/** Un campo elegido para una ranura. `agg` vacío: entra como agrupación, sin agregar. */
export interface FieldPick {
  readonly column: string;
  readonly agg: Aggregation | null;
  /** Lo elegido solo para este campo (`lista.*.clave`): viaja con él si se quitan otros. */
  readonly options?: Readonly<Record<string, AskedValue>>;
}

export interface WidgetChoice {
  readonly title: string;
  readonly dataset: EditorDataset | null;
  readonly fields: Readonly<Record<string, readonly FieldPick[]>>;
  /** El nombre del tipo en el idioma de la persona: el texto de partida de lo que exija uno. */
  readonly typeName: string;
  /** El valor, ya leído, de cada parámetro que lo pide (`pendingParameters`). */
  readonly values?: Readonly<Record<string, unknown>>;
  /** El widget le pregunta a un modelo en vez de leer un dataset: entonces `dataset` es `null`. */
  readonly model?: ModelChoice | undefined;
  /** Con qué se compara y qué parámetro de período se desplaza (ADR 0264). */
  readonly compare?: CompareChoice | undefined;
  /** La columna de fecha por la que se dibuja la minitendencia. */
  readonly trend?: string | undefined;
  /** Lo elegido de las opciones del widget que se preguntan al agregar, por su camino. */
  readonly asked?: Readonly<Record<string, AskedValue>>;
}

/** Los períodos contra los que la galería sabe comparar sin preguntar nada más. */
export const GALLERY_COMPARISONS = ["previous_period", "previous_year"] as const;

export interface CompareChoice {
  readonly against: (typeof GALLERY_COMPARISONS)[number];
  readonly rangeParam: string;
}

/** Los parámetros del dataset que dicen un período: solo con uno hay con qué comparar. */
export function periodParameters(dataset: EditorDataset): readonly EditorParameter[] {
  return dataset.parameters.filter((parameter) => parameter.type === "date_range");
}

/** Las columnas por las que se puede seguir algo en el tiempo: fechas sin hora. */
export function trendColumns(dataset: EditorDataset) {
  return dataset.columns.filter((column) => column.type === "date");
}

const NUMERIC: readonly DatasetColumnType[] = ["integer", "decimal", "float"];

/** Las agregaciones que se ofrecen para una columna en una ranura; `null` es «agrupar por ella». */
export function aggregationsFor(
  slot: Pick<EditorSlot, "roles">,
  type: DatasetColumnType,
): readonly (Aggregation | null)[] {
  const out: (Aggregation | null)[] = [];
  const numeric = NUMERIC.includes(type);
  if (slot.roles.includes("measure")) {
    out.push(
      ...FIELD_AGGREGATIONS.filter((agg) => numeric || agg === "count" || agg === "count_distinct"),
    );
  }
  if (slot.roles.includes("dimension")) {
    // Un número se propone primero sumado; lo demás, primero como agrupación.
    if (numeric) out.push(null);
    else out.unshift(null);
  }
  return out;
}

/** Las columnas del dataset que una ranura acepta. */
export function columnsFor(slot: EditorSlot, dataset: EditorDataset) {
  return dataset.columns.filter(
    (c) => slot.types.includes(c.type) && aggregationsFor(slot, c.type).length > 0,
  );
}

/** El campo que se propone para una ranura: la primera columna que sirve y aún no está. */
export function nextPick(
  slot: EditorSlot,
  dataset: EditorDataset,
  picks: readonly FieldPick[],
): FieldPick | null {
  const columns = columnsFor(slot, dataset);
  const column = columns.find((c) => !picks.some((p) => p.column === c.name)) ?? columns[0];
  if (!column) return null;
  return { column: column.name, agg: aggregationsFor(slot, column.type)[0] ?? null };
}

/**
 * Lo que se propone al elegir un dataset. Una tabla parte mostrando las filas tal cual, con todas
 * las columnas que le caben; lo demás, con un campo en cada ranura obligatoria.
 */
export function initialPicks(
  type: EditorWidgetType,
  dataset: EditorDataset,
): Record<string, FieldPick[]> {
  const out: Record<string, FieldPick[]> = {};
  for (const slot of type.data?.slots ?? []) {
    if (slot.min === 0) continue;
    if (type.category === "tables" && slot.roles.includes("dimension") && slot.max > 1) {
      const rows = columnsFor(slot, dataset)
        .filter((c) => aggregationsFor(slot, c.type).includes(null))
        .slice(0, slot.max)
        .map((c) => ({ column: c.name, agg: null }));
      if (rows.length >= slot.min) {
        out[slot.name] = rows;
        continue;
      }
    }
    const first = nextPick(slot, dataset, []);
    if (first) out[slot.name] = [first];
  }
  return out;
}

/** Las ranuras obligatorias que todavía no tienen los campos que piden. */
export function missingSlots(type: EditorWidgetType, choice: WidgetChoice): readonly EditorSlot[] {
  if (type.data === null) return [];
  const picked = Object.values(choice.fields).some((list) => list.length > 0);
  if (!type.data.required && !picked) return [];
  return type.data.slots.filter((slot) => (choice.fields[slot.name]?.length ?? 0) < slot.min);
}

const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

/** Un nombre válido del documento a partir de un texto cualquiera. */
function nameFrom(text: string, fallback: string): string {
  const clean = text
    .normalize("NFD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .slice(0, 36)
    .replace(/_+$/, "");
  return PAGE_NAME_PATTERN.test(clean) ? clean : fallback;
}

function unused(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const next = `${base.slice(0, 36)}_${n}`;
    if (!taken.has(next)) return next;
  }
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const isBox = (value: unknown): value is Box =>
  isRecord(value) && ["x", "y", "w", "h"].every((k) => typeof value[k] === "number");

/**
 * Dónde va una pieza nueva sin dejar huecos: cada fila suma el ancho de la grilla y sus piezas
 * tienen el mismo alto. Toma lo que sobra de la última fila; si esa fila está repartida en partes
 * iguales y su alto se parece al que pide la nueva (a lo más una fila de diferencia), se reparte de
 * nuevo con ella, sin bajar de su ancho recomendado; si no, abre una fila entera. Al repartir,
 * cambia las cajas que recibe.
 */
export function placeBox(taken: readonly Box[], size: EditorBox, min: EditorBox): Box {
  const h = Math.max(size.h, 1);
  const bottom = taken.reduce((max, b) => Math.max(max, b.y + b.h), 0);
  const fresh = { x: 0, y: bottom, w: PAGE_GRID_COLUMNS, h };
  const top = Math.min(...taken.filter((b) => b.y + b.h === bottom).map((b) => b.y));
  const row = taken.filter((b) => b.y + b.h > top).sort((a, b) => a.x - b.x);
  const first = row[0];
  if (!first || row.some((b) => b.y !== first.y || b.h !== first.h)) return fresh;
  let used = 0;
  for (const box of row) {
    if (box.x !== used) return fresh;
    used += box.w;
  }
  const left = PAGE_GRID_COLUMNS - used;
  if (left > 0) {
    return left >= min.w && first.h >= min.h ? { x: used, y: first.y, w: left, h: first.h } : fresh;
  }
  const share = PAGE_GRID_COLUMNS / (row.length + 1);
  const even = first.h >= min.h && Math.abs(first.h - h) <= 1 && row.every((b) => b.w === first.w);
  if (!even || !Number.isInteger(share) || share < size.w) return fresh;
  row.forEach((box, index) => {
    box.x = index * share;
    box.w = share;
  });
  return { x: row.length * share, y: first.y, w: share, h: first.h };
}

type Inside = { readonly widget: string; readonly area: string };

/**
 * Where a new filter goes: the page's first filter bar (ADR 0296), known by what its type
 * declares: a control with an area for others. A container never goes into one.
 */
function filterRowFor(
  widgets: readonly unknown[],
  type: EditorWidgetType,
  types: readonly EditorWidgetType[],
): Inside | null {
  if (type.category !== "controls" || type.areas) return null;
  for (const widget of widgets) {
    const { id, type: name } = record(widget);
    const bar = types.find((t) => t.type === name && t.category === "controls");
    const area = bar?.areas?.[0];
    if (area !== undefined && typeof id === "string") return { widget: id, area };
  }
  return null;
}

function layoutFor(
  widgets: readonly unknown[],
  type: EditorWidgetType,
  inside: Inside | null = null,
) {
  const place = (breakpoint: "phone" | "tablet" | "desktop") => {
    const taken = widgets.flatMap((widget) => {
      const layout = record(record(widget).layout);
      const box = layout[breakpoint];
      // Los de un contenedor tienen su propia grilla.
      const parent = layout.parent === undefined ? null : record(layout.parent);
      const beside =
        inside === null
          ? parent === null
          : parent?.widget === inside.widget && parent.area === inside.area;
      return beside && isBox(box) ? [box] : [];
    });
    return placeBox(taken, type.sizes[breakpoint], type.minSizes[breakpoint]);
  };
  return {
    phone: place("phone"),
    tablet: place("tablet"),
    desktop: place("desktop"),
    ...(inside === null ? {} : { parent: inside }),
  };
}

/**
 * El alias de un dataset o un modelo en la página: el que ya tenga, o uno nuevo por su nombre.
 */
function aliasOf(
  declared: Record<string, unknown>,
  source: Pick<EditorDataset | EditorModel, "id" | "name">,
  fallback: string,
): string {
  const found = Object.entries(declared).find(
    ([, d]) => String(record(d).id).toLowerCase() === source.id.toLowerCase(),
  );
  if (found) return found[0];
  const alias = unused(nameFrom(source.name, fallback), new Set(Object.keys(declared)));
  declared[alias] = { id: source.id };
  return alias;
}

/** El valor de partida de una variable que se crea para que un parámetro tenga con qué llenarse. */
function parameterDefault(parameter: EditorParameter): unknown {
  if (parameter.type === "date_range") {
    return { kind: "relative", preset: "last_days", days: 30, previous: false };
  }
  if (parameter.type === "date") return { kind: "relative", preset: "today" };
  return null;
}

const isPeriod = (parameter: EditorParameter) =>
  parameter.type === "date" || parameter.type === "date_range";

/**
 * La variable de la página que ya sirve para un parámetro. Un período sirve para todos los que
 * piden uno (la página se filtra por uno solo); lo demás, solo la de su mismo nombre: dos textos
 * distintos no comparten valor.
 */
function variableFor(
  variables: Record<string, unknown>,
  parameter: EditorParameter,
): string | undefined {
  const fits = (name: string) => {
    const found = record(variables[name]);
    return (
      found.type === parameter.type &&
      (parameter.type !== "list" || found.itemType === (parameter.itemType ?? "text"))
    );
  };
  const own = nameFrom(parameter.name, "value");
  if (fits(own)) return own;
  return isPeriod(parameter) ? Object.keys(variables).find(fits) : undefined;
}

/**
 * Los parámetros cuyo valor hay que pedir: obligatorios, sin valor en el dataset y sin una variable
 * de la página que ya traiga uno. Sin él, el widget fallaría siempre. Los períodos parten con uno
 * relativo.
 */
export function pendingParameters(
  variables: unknown,
  dataset: EditorDataset,
): readonly EditorParameter[] {
  const known = record(variables);
  return dataset.parameters.filter((parameter) => {
    if (!parameter.needsValue || isPeriod(parameter)) return false;
    const name = variableFor(known, parameter);
    const value = name === undefined ? null : record(known[name]).default;
    return value === null || value === undefined;
  });
}

/**
 * El valor escrito para un parámetro, en su tipo; `undefined` si no vale. Los números se leen como
 * los escribe el espacio (ADR 0229).
 */
export function parameterInput(
  parameter: EditorParameter,
  written: string,
  numbers: WrittenNumbers,
): unknown {
  const text = written.trim();
  if (text === "") return undefined;
  const number = (part: string) => numbers.read(part) ?? undefined;
  if (parameter.type === "text") return text;
  if (parameter.type === "number") return number(text);
  if (parameter.type === "boolean") {
    return text === "true" ? true : text === "false" ? false : undefined;
  }
  if (parameter.type === "choice") {
    return parameter.choices.some((c) => c.value === written) ? written : undefined;
  }
  const items = text
    .split(listSeparator(parameter, numbers))
    .map((part) => part.trim())
    .filter((part) => part !== "");
  const values = parameter.itemType === "number" ? items.map(number) : items;
  return values.length > 0 && values.every((v) => v !== undefined) ? values : undefined;
}

/** Con qué se separa una lista: una de números no puede usar la coma si es la de los decimales. */
export function listSeparator(parameter: EditorParameter, numbers: WrittenNumbers): "," | ";" {
  return parameter.itemType === "number" && numbers.decimal === "," ? ";" : ",";
}

/**
 * Los parámetros que el dataset exige: cada uno lee una variable de la página, que se crea si falta.
 * El período que se compara también, si el dataset no trae uno: sin período no hay contra qué.
 */
function parameterValues(
  variables: Record<string, unknown>,
  dataset: EditorDataset,
  given: Readonly<Record<string, unknown>>,
  compared: string | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const parameter of dataset.parameters) {
    if (!parameter.needsValue && !(parameter.name === compared && !parameter.hasDefault)) continue;
    const value = given[parameter.name];
    let name = variableFor(variables, parameter);
    if (name === undefined) {
      name = unused(nameFrom(parameter.name, "value"), new Set(Object.keys(variables)));
      variables[name] = {
        type: parameter.type,
        ...(parameter.type === "list" ? { itemType: parameter.itemType ?? "text" } : {}),
        default: value ?? parameterDefault(parameter),
      };
    } else if (value !== undefined) {
      const known = record(variables[name]);
      if (known.default === null || known.default === undefined) {
        variables[name] = { ...known, default: value };
      }
    }
    out[parameter.name] = { kind: "variable", name };
  }
  return out;
}

/** La variable que escribe un control: una de un tipo que sabe escribir, o una nueva. */
function controlVariable(
  variables: Record<string, unknown>,
  writes: readonly PageVariableType[],
  base: string,
  label: string,
): string | null {
  const found = Object.keys(variables).find((name) =>
    (writes as readonly string[]).includes(String(record(variables[name]).type)),
  );
  if (found !== undefined) return found;
  // Una variable de campo pide sus candidatos: la escribe la persona.
  const type = writes.find((t) => t !== "field");
  if (type === undefined) return null;
  const name = unused(base, new Set(Object.keys(variables)));
  variables[name] = {
    type,
    ...(label === "" ? {} : { label: label.slice(0, 80) }),
    ...(type === "list" ? { itemType: "text" } : {}),
    default: null,
  };
  return name;
}

function dataFor(
  type: EditorWidgetType,
  choice: WidgetChoice,
  alias: string,
  params: Record<string, unknown>,
) {
  const slots: Record<string, string[]> = {};
  const groupBy: string[] = [];
  const measures: { name: string; agg: Aggregation; field: string }[] = [];
  const taken = new Set(
    Object.values(choice.fields).flatMap((picks) => picks.map((p) => p.column)),
  );
  const measureName = (column: string, agg: Aggregation) => {
    const known = measures.find((m) => m.field === column && m.agg === agg);
    if (known) return known.name;
    // Una suma se llama como su columna: ese nombre es el que algunos widgets muestran.
    const name = unused(nameFrom(agg === "sum" ? column : `${agg}_${column}`, agg), taken);
    taken.add(name);
    measures.push({ name, agg, field: column });
    return name;
  };
  for (const slot of type.data?.slots ?? []) {
    const picks = choice.fields[slot.name] ?? [];
    if (picks.length === 0) continue;
    slots[slot.name] = picks.map((pick) => {
      if (pick.agg !== null) return measureName(pick.column, pick.agg);
      if (!groupBy.includes(pick.column)) groupBy.push(pick.column);
      return pick.column;
    });
  }
  // Sin medidas, una tabla muestra las filas tal cual; lo demás agrupa para no repetir.
  const group = groupBy.length > 0 && (measures.length > 0 || type.category !== "tables");
  const shape = {
    ...(group ? { groupBy } : {}),
    ...(measures.length > 0 ? { measures } : {}),
  };
  // Sin medidas no hay cifra que comparar (la revisión de la página lo rechaza).
  const compare = measures.length === 0 ? null : compareFor(type, choice);
  const extra = {
    ...trendFor(type, choice, slots, measures),
    ...(group ? totalsFor(type, slots, measures) : {}),
  };
  return {
    dataset: alias,
    params,
    ...(Object.keys(shape).length > 0 ? { shape } : {}),
    slots,
    ...(compare === null ? {} : { compare }),
    ...(Object.keys(extra).length === 0 ? {} : { extra }),
  };
}

/** La comparación elegida, si el tipo la sabe mostrar y el dataset tiene ese período. */
function compareFor(type: EditorWidgetType, choice: WidgetChoice) {
  const { compare, dataset } = choice;
  if (type.data?.compare !== true || compare === undefined || dataset === null) return null;
  const periods = periodParameters(dataset);
  if (!periods.some((p) => p.name === compare.rangeParam)) return null;
  return {
    against: { kind: compare.against },
    // Con un solo período no hace falta decir cuál (así se lee mejor el documento).
    ...(periods.length > 1 ? { rangeParam: compare.rangeParam } : {}),
  };
}

/**
 * El total de las medidas elegidas, con el nombre de sus columnas. Solo con grupos: sin ellos el
 * total sería la misma fila, y con las filas tal cual no hay cómo saber qué se puede sumar.
 */
function totalsFor(
  type: EditorWidgetType,
  slots: Readonly<Record<string, readonly string[]>>,
  measures: readonly { name: string; agg: Aggregation; field: string }[],
) {
  const totals = type.data?.totals;
  if (!totals) return {};
  const shown = new Set(slots[totals.source] ?? []);
  const summed = measures.filter((m) => shown.has(m.name)).slice(0, totals.max);
  if (summed.length === 0) return {};
  return {
    [totals.extra]: {
      shape: { measures: summed },
      slots: { [totals.values]: summed.map((m) => m.name) },
    },
  };
}

/** La forma que sigue en el tiempo las medidas elegidas, por la columna de fecha que se pidió. */
function trendFor(
  type: EditorWidgetType,
  choice: WidgetChoice,
  slots: Readonly<Record<string, readonly string[]>>,
  measures: readonly { name: string; agg: Aggregation; field: string }[],
) {
  const trend = type.data?.trend;
  const column = choice.trend;
  if (!trend || column === undefined || choice.dataset === null) return null;
  if (!trendColumns(choice.dataset).some((c) => c.name === column)) return null;
  const followed = (slots[trend.source] ?? [])
    .slice(0, trend.max)
    .flatMap((name) => measures.find((m) => m.name === name) ?? []);
  // Una posición por cada indicador: si alguno no es una medida, no hay cómo emparejarlos.
  if (
    followed.length === 0 ||
    followed.length !== Math.min(slots[trend.source]?.length ?? 0, trend.max)
  ) {
    return null;
  }
  const unique = [...new Map(followed.map((m) => [m.name, m])).values()];
  return {
    [trend.extra]: {
      shape: { groupBy: [column], measures: unique },
      slots: { [trend.axis]: [column], [trend.values]: followed.map((m) => m.name) },
    },
  };
}

/**
 * Las opciones que la persona cambió al agregar (`askOnAdd`, ADR 0264). Solo las de lo que de
 * verdad quedó puesto en los datos, y solo las que no quedan en su valor inicial. Las de una lista
 * (`lista.*.clave`) van en el orden de los campos de la primera ranura del tipo.
 */
function askedOptions(
  type: EditorWidgetType,
  choice: WidgetChoice,
  data: { readonly compare?: unknown; readonly extra?: Readonly<Record<string, unknown>> } | null,
): Record<string, unknown> {
  const spec = type.data;
  if (spec === null || data === null) return {};
  const followed = spec.trend !== null && data.extra?.[spec.trend.extra] !== undefined;
  // Cada opción con cuántos campos de la primera ranura alcanza.
  const wanted = [
    ...(data.compare === undefined
      ? []
      : spec.asked.compare.map((option) => ({ option, upTo: Number.POSITIVE_INFINITY }))),
    ...(followed ? spec.asked.trend.map((option) => ({ option, upTo: spec.trend?.max ?? 0 })) : []),
  ];
  const picks = choice.fields[spec.slots[0]?.name ?? ""] ?? [];
  const single: Record<string, AskedValue> = {};
  const lists = new Map<string, Record<string, AskedValue>[]>();
  for (const { option, upTo } of wanted) {
    const [head = "", , key] = option.path.split(".");
    if (key === undefined) {
      const value = choice.asked?.[option.path];
      if (value !== undefined && value !== option.fallback) single[head] = value;
      continue;
    }
    picks.forEach((pick, index) => {
      const value = pick.options?.[option.path];
      if (pick.agg === null || index >= upTo) return;
      if (value === undefined || value === option.fallback) return;
      const items = lists.get(head) ?? picks.map((): Record<string, AskedValue> => ({}));
      const item = items[index];
      if (item) item[key] = value;
      lists.set(head, items);
    });
  }
  return { ...single, ...Object.fromEntries(lists) };
}

/** El documento con un widget más, al final de la página (`placeBox`). No cambia el que recibe. */
export function addWidget(
  document: DocumentObject,
  type: EditorWidgetType,
  choice: WidgetChoice,
  /** Every installed type: to know which widgets of the page take others. */
  types: readonly EditorWidgetType[] = [],
): DocumentObject {
  const next: DocumentObject = structuredClone(document);
  const widgets = Array.isArray(next.widgets) ? next.widgets : [];
  const datasets = record(next.datasets);
  const models = record(next.models);
  const variables = record(next.variables);
  const id = unused(
    nameFrom(type.type, "widget"),
    new Set(widgets.map((w) => String(record(w).id))),
  );
  const title = choice.title.trim();
  const picked = Object.values(choice.fields).some((list) => list.length > 0);
  const data =
    type.data !== null && choice.dataset !== null && picked
      ? dataFor(
          type,
          choice,
          aliasOf(datasets, choice.dataset, "data"),
          parameterValues(
            variables,
            choice.dataset,
            choice.values ?? {},
            type.data.compare ? choice.compare?.rangeParam : undefined,
          ),
        )
      : null;
  const asked = choice.model;
  const modelData =
    type.data?.model === true &&
    asked !== undefined &&
    Object.values(asked.picks).some((list) => list.length > 0)
      ? modelDataFor(type, asked, aliasOf(models, asked.model, "model"))
      : null;
  const variable =
    type.category === "controls" && type.writes.length > 0
      ? controlVariable(variables, type.writes, id, title)
      : null;
  widgets.push({
    id,
    type: type.type,
    typeVersion: type.version,
    ...(title === "" ? {} : { title: title.slice(0, 200) }),
    layout: layoutFor(widgets, type, filterRowFor(widgets, type, types)),
    ...(data === null ? {} : { data }),
    ...(modelData === null ? {} : { modelData }),
    options: {
      ...starterOptions(type.optionSchema, title === "" ? choice.typeName : title),
      ...askedOptions(type, choice, data),
    },
    ...(variable === null
      ? {}
      : { interactions: [{ on: "change", action: "set_variable", variable }] }),
  });
  next.datasets = datasets;
  if (modelData !== null) {
    next.models = models;
    // Preguntar a un modelo es de la versión de hoy; una página anterior ya es una de ella.
    next.schemaVersion = pageDocument.currentVersion;
  }
  next.variables = variables;
  next.widgets = widgets;
  return next;
}

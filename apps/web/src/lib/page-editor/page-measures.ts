/**
 * The measures a page declares over a model (ADR 0390). Whoever fills a slot, names a field or looks at
 * what goes together sees them as one more of the model; what changes is where each one is written.
 */
import {
  type PageMeasure,
  pageMeasureSchema,
  type QuestionFormulas,
  questionFormulas,
} from "@mixto/core";
import { type DataModel, withOwnColumns } from "@mixto/core/data-model";
import { namesIn, withMeasureNames } from "@mixto/core/formula";
import { isRecord, nameFrom, toCurrentVersion } from "./document";
import { aliasOf, unused } from "./insert-widget";
import type { DocumentObject, EditorModel, EditorModelColumn, EditorModelField } from "./model";

type Dict = Record<string, unknown>;
const record = (value: unknown): Dict => (isRecord(value) ? value : {});
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** What is written of one, whichever model it is of. */
export type WrittenMeasure = Omit<PageMeasure, "model">;

/** Those of the page, in its order. One half written by hand is not there yet: who saves it says so. */
export function pageMeasures(document: DocumentObject | null): ReadonlyMap<string, PageMeasure> {
  return new Map(
    Object.entries(record(document?.measures)).flatMap(([name, one]) => {
      const read = pageMeasureSchema.safeParse(one);
      return read.success ? [[name, read.data] as const] : [];
    }),
  );
}

const sameId = (declared: unknown, id: string) =>
  String(record(declared).id).toLowerCase() === id.toLowerCase();

/** What a page calls that model; a page may call it by more than one name. */
const aliasesOf = (document: DocumentObject | null, modelId: string): ReadonlySet<string> =>
  new Set(
    Object.entries(record(document?.models)).flatMap(([alias, one]) =>
      sameId(one, modelId) ? [alias] : [],
    ),
  );

const once = <Thing>(all: readonly Thing[], keyOf: (one: Thing) => string): readonly Thing[] => [
  ...new Map(all.map((one) => [keyOf(one), one])).values(),
];

/** One of the page as a measure of its model, with what it takes from those of it that it uses. */
export function measureField(
  model: EditorModel,
  name: string,
  { label, description, formula, format }: WrittenMeasure,
  measures: readonly (EditorModelField | null | undefined)[] = model.fields.filter(
    (one) => one.role === "measure",
  ),
): EditorModelField {
  const named = namesIn(formula);
  const uses = new Set(named.measures.map((one) => one.name));
  const used = measures.flatMap((one) => (one && uses.has(one.name) ? [one] : []));
  const own = named.columns.flatMap(({ table, name: column }): EditorModelColumn[] =>
    table === undefined ? [] : [{ table, column }],
  );
  const columns = once([...own, ...used.flatMap((one) => one.columns ?? [])], (one) =>
    JSON.stringify([one.table, one.column]),
  );
  const tables = [
    ...named.tables.map((one) => one.name),
    ...own.map((one) => one.table),
    ...used.flatMap((one) => one.tables ?? []),
  ];
  const isHidden = ({ table, column }: EditorModelColumn) =>
    model.tables
      ?.find((one) => one.name === table)
      ?.columns?.some((one) => one.name === column && one.hidden === true) === true;
  return {
    name,
    label,
    description: description ?? null,
    role: "measure",
    type: "decimal",
    levels: [],
    levelRequired: false,
    money: format?.kind === "currency",
    unit:
      format?.kind === "percent" ? "%" : format?.kind === "number" ? (format.unit ?? null) : null,
    calculation: { kind: "formula", formula },
    columns,
    tables: once(tables, (one) => one),
    page: true,
    // What it takes from a column kept from everyone is kept as well.
    ...(columns.some(isHidden) || used.some((one) => one.hidden === true) ? { hidden: true } : {}),
  };
}

/** The models with the measures the page has over each one. */
export function withPageMeasures(
  models: readonly EditorModel[],
  document: DocumentObject | null,
): readonly EditorModel[] {
  const all = pageMeasures(document);
  if (all.size === 0) return models;
  return models.map((model) => {
    const aliases = aliasesOf(document, model.id);
    const own = [...all].filter(([, one]) => aliases.has(one.model));
    if (own.length === 0) return model;
    const known = new Map(
      model.fields.flatMap((one) => (one.role === "measure" ? [[one.name, one] as const] : [])),
    );
    const declared = new Map(own);
    const resolve = (name: string, inside: ReadonlySet<string>): EditorModelField | null => {
      const found = known.get(name);
      const measure = declared.get(name);
      // One that uses itself gives no figure: the check says it.
      if (found !== undefined || measure === undefined || inside.has(name)) return found ?? null;
      const used = namesIn(measure.formula).measures.map((one) =>
        resolve(one.name, new Set([...inside, name])),
      );
      const field = measureField(model, name, measure, used);
      known.set(name, field);
      return field;
    };
    const added = own.flatMap(([name]) => resolve(name, new Set()) ?? []);
    const measures = model.fields.filter((one) => one.role === "measure");
    const rest = model.fields.filter((one) => one.role !== "measure");
    return { ...model, fields: [...measures, ...added, ...rest] };
  });
}

/** A measure that was left in a model, from then on. */
export interface LeftInModel {
  readonly modelId: string;
  /** As the model offers it. */
  readonly field: EditorModelField;
  /** As it is published. */
  readonly measure: DataModel["measures"][string];
}

/** Those of the page that were left in the model (`names`: what each one is called there). */
export function leftInModel(
  model: EditorModel,
  document: DocumentObject,
  names: Readonly<Record<string, string>>,
): readonly LeftInModel[] {
  const own = { ...model, fields: model.fields.filter((one) => one.page !== true) };
  const [whole] = withPageMeasures([own], document);
  return [...pageMeasures(document)].flatMap(([before, { model: _model, formula, ...said }]) => {
    const name = names[before];
    const field = whole?.fields.find((one) => one.page === true && one.name === before);
    if (name === undefined || field === undefined) return [];
    const value = {
      kind: "formula" as const,
      formula: withMeasureNames(formula, (used) => names[used] ?? used),
    };
    const { page: _page, ...offered } = field;
    return [
      {
        modelId: model.id,
        field: { ...offered, name, calculation: value },
        measure: { ...said, value },
      },
    ];
  });
}

const has = (models: readonly EditorModel[], { modelId, field }: LeftInModel) =>
  models.find((one) => one.id === modelId)?.fields.some((one) => one.name === field.name) === true;

/** Those that what was last read of the models does not bring yet. */
export const stillToCome = (
  models: readonly EditorModel[],
  left: readonly LeftInModel[],
): readonly LeftInModel[] => left.filter((one) => !has(models, one));

/** The models with what was left in them, also before they are read again. */
export function withLeft(
  models: readonly EditorModel[],
  left: readonly LeftInModel[],
): readonly EditorModel[] {
  const missing = stillToCome(models, left);
  if (missing.length === 0) return models;
  return models.map((model) => {
    const added = missing.flatMap(({ modelId, field }) => (modelId === model.id ? [field] : []));
    return added.length === 0 ? model : { ...model, fields: [...model.fields, ...added] };
  });
}

/** Those the page has over that model as a question brings them. */
export function formulasOver(
  document: DocumentObject | null,
  modelId: string,
  only?: readonly string[],
): QuestionFormulas {
  const all = pageMeasures(document);
  const measures = Object.fromEntries(all);
  return Object.assign(
    {},
    ...[...aliasesOf(document, modelId)].map((alias) =>
      questionFormulas(
        { measures },
        alias,
        [...all].flatMap(([name, one]) =>
          one.model === alias && (only === undefined || only.includes(name)) ? [name] : [],
        ),
      ),
    ),
  );
}

/** What is published with what the page adds to it: what its charts are asked to. */
export const withThoseOfPage = (
  published: DataModel,
  document: DocumentObject | null,
  modelId: string,
): DataModel => withOwnColumns(published, formulasOver(document, modelId));

// ── What uses each one ─────────────────────────────────────────────────────────────────

/** What a chart asks of a model by its name. */
function asksFor(widget: unknown, name: string): boolean {
  const { measures, sort, slots } = record(record(widget).modelData);
  return (
    list(measures).includes(name) ||
    list(sort).some((one) => record(one).field === name) ||
    Object.values(record(slots)).some((fields) => list(fields).includes(name))
  );
}

export interface MeasureUsers {
  /** The charts that ask for it, by their id. */
  readonly charts: readonly string[];
  /** The measures of the page whose formula names it, by their label. */
  readonly measures: readonly string[];
}

export const measureUsers = (document: DocumentObject | null, name: string): MeasureUsers => ({
  charts: list(document?.widgets).flatMap((one) =>
    asksFor(one, name) ? [String(record(one).id)] : [],
  ),
  measures: [...pageMeasures(document).values()].flatMap((one) =>
    namesIn(one.formula).measures.some((used) => used.name === name) ? [one.label] : [],
  ),
});

// ── What is written ────────────────────────────────────────────────────────────────────

/** Every name that starts with `_` in a page: those of its measures and those each chart brings. */
const ownNames = (document: DocumentObject): ReadonlySet<string> =>
  new Set([
    ...Object.keys(record(document.measures)),
    ...list(document.widgets).flatMap((one) =>
      Object.keys(record(record(record(one).modelData).columns)),
    ),
  ]);

/** The page with that measure: `name` says which one it changes; without it, it is one more. */
export function writeMeasure(
  document: DocumentObject,
  model: Pick<EditorModel, "id" | "name">,
  name: string | null,
  written: WrittenMeasure,
): { readonly document: DocumentObject; readonly name: string } {
  const next: DocumentObject = structuredClone(document);
  const models = record(next.models);
  const alias = aliasOf(models, model, "model");
  next.models = models;
  toCurrentVersion(next);
  const measures = record(next.measures);
  const key = name ?? unused(`_${nameFrom(written.label, "measure")}`, ownNames(next));
  // One that was already there goes on being of the model it was of.
  const before = record(measures[key]).model;
  measures[key] = { model: typeof before === "string" ? before : alias, ...written };
  next.measures = measures;
  return { document: next, name: key };
}

/** The page without it; `null` while something uses it. */
export function removeMeasure(document: DocumentObject, name: string): DocumentObject | null {
  const { charts, measures } = measureUsers(document, name);
  if (charts.length > 0 || measures.length > 0) return null;
  const { [name]: _gone, ...rest } = record(document.measures);
  return { ...document, measures: rest };
}

/**
 * The page once some of its measures are of the model (`names`: what each one is called there): its
 * charts and its other measures ask the model for them.
 */
export function inTheModel(
  document: DocumentObject,
  names: Readonly<Record<string, string>>,
): DocumentObject {
  const to = (name: unknown) =>
    typeof name === "string" && Object.hasOwn(names, name) ? names[name] : name;
  const next: DocumentObject = structuredClone(document);
  next.measures = Object.fromEntries(
    Object.entries(record(next.measures)).flatMap(([name, one]) => {
      if (Object.hasOwn(names, name)) return [];
      const read = pageMeasureSchema.safeParse(one);
      if (!read.success) return [[name, one]];
      const formula = withMeasureNames(read.data.formula, (used) => String(to(used)));
      return [[name, { ...read.data, formula }]];
    }),
  );
  /** The variables that choose among the measures of a model (ADR 0438). */
  const choosing = new Set<string>();
  for (const widget of list(next.widgets)) {
    const { modelData } = record(widget);
    if (!isRecord(modelData)) continue;
    for (const field of Object.values(record(modelData.slots)).flatMap(list)) {
      if (isRecord(field)) choosing.add(String(field.name));
    }
    if (Array.isArray(modelData.measures)) modelData.measures = modelData.measures.map(to);
    for (const one of list(modelData.sort)) if (isRecord(one)) one.field = to(one.field);
    if (!isRecord(modelData.slots)) continue;
    modelData.slots = Object.fromEntries(
      Object.entries(modelData.slots).map(([slot, fields]) => [slot, list(fields).map(to)]),
    );
  }
  for (const name of choosing) {
    const variable = record(record(next.variables)[name]);
    if (!Array.isArray(variable.choices)) continue;
    variable.default = to(variable.default);
    variable.choices = variable.choices.map((one) => ({
      ...record(one),
      field: to(record(one).field),
    }));
  }
  return next;
}

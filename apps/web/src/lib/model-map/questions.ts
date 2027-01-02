/**
 * What the screen of a model asks to show it with its figures (ADR 0360). Each question goes with the
 * document it is asked to: that of the screen, with the pieces that only serve to ask (how many rows
 * a table has, how many of them find their match) put in it and never saved.
 */
import type {
  DatasetColumnType,
  FILTER_NULL_OPS,
  QuestionColumn,
  QuestionFormulas,
} from "@mixto/core";
import {
  type DataModel,
  type DataModelDateKind,
  type DataModelMeasure,
  type DataModelRelation,
  dataModelDateKinds,
  dataModelOrderOf,
  usesComparison,
} from "@mixto/core/data-model";
import { namesIn } from "@mixto/core/formula";
import {
  askedNames,
  nameFor,
  type ProblemSection,
  problemPlace,
  removeDimension,
  removeMeasure,
  removeRelation,
  removeSet,
  removeTable,
  usesOfDimension,
  usesOfMeasure,
  usesOfSet,
  usesOfTable,
} from "@/lib/model-editor/document";

export interface AskedCut {
  readonly dimension: string;
  readonly level?: string;
}

export interface ModelQuestion {
  /** What the model does not declare and only this question brings (ADR 0368 and 0390). */
  readonly columns?: Readonly<Record<string, QuestionColumn>>;
  readonly measures: readonly string[];
  readonly by?: readonly AskedCut[];
  readonly filters?: readonly {
    readonly field: string;
    readonly op: (typeof FILTER_NULL_OPS)[number];
  }[];
  readonly relations?: readonly string[];
  readonly sort?: readonly { readonly field: string; readonly direction: "asc" | "desc" }[];
  readonly limit?: { readonly count: number; readonly rest: boolean };
}

export interface Asked {
  readonly document: DataModel;
  readonly question: ModelQuestion;
}

/** The most measures one question takes. */
const MEASURES_PER_QUESTION = 50;

const inParts = <T>(all: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(all.length / size) }, (_, at) =>
    all.slice(at * size, (at + 1) * size),
  );

/**
 * The model with only what joins its tables: what is put in it to ask cannot clash with anything. Its sets
 * go too: each one names a field and measures, and here there are none.
 */
const onlyTables = ({ sets: _sets, ...model }: DataModel): DataModel => ({
  ...model,
  dimensions: {},
  hierarchies: {},
  measures: {},
});

/** Counts the rows of a table; of one that is a photo per date, those of the last one. */
const countOf = (model: DataModel, table: string): DataModelMeasure => ({
  table,
  value: { kind: "aggregate", agg: "count_rows" },
  ...(model.tables[table]?.kind === "snapshot" ? { overTime: "last" as const } : {}),
});

/**
 * How many rows each table has. Each one is asked on its own: that way it says when it was read, and
 * one that cannot be read does not take the others with it. `only`: those of these tables.
 */
export function rowCounts(
  model: DataModel,
  only?: readonly string[],
): Readonly<Record<string, Asked>> {
  const { rates: _rates, time, ...rest } = onlyTables(model);
  // Of the calendar only the zone: its own table is another one.
  const { calendar: _calendar, ...zone } = time ?? {};
  const base = {
    ...rest,
    ...(time === undefined ? {} : { time: zone as typeof time }),
    relations: {},
    openTables: [],
  };
  return Object.fromEntries(
    Object.entries(model.tables)
      .filter(([name]) => only === undefined || only.includes(name))
      .map(([name, table]) => [
        name,
        {
          document: {
            ...base,
            tables: { [name]: table },
            measures: { table_rows: countOf(model, name) },
          },
          question: { measures: ["table_rows"] },
        },
      ]),
  );
}

/**
 * The figure of each measure today, or of `only` some. One that compares periods needs one, and here
 * there is none.
 */
export function figures(model: DataModel, only?: readonly string[]): Asked[] {
  const names = (only ?? Object.keys(model.measures)).filter(
    (name) => model.measures[name] !== undefined && !usesComparison(model, name),
  );
  return inParts(names, MEASURES_PER_QUESTION).map((measures) => ({
    document: model,
    question: { measures },
  }));
}

/** Without what they are called: writing a name does not ask for anything again. */
const unlabeled = (formulas: QuestionFormulas): QuestionFormulas =>
  Object.fromEntries(
    Object.entries(formulas).map(([name, { description: _description, ...one }]) => [
      name,
      { ...one, label: name },
    ]),
  );

/**
 * The figure of each measure a page declares over the model (ADR 0390). Each one is asked on its own,
 * with those it uses: changing one asks for that one again, and not for all.
 */
export function formulaFigures(model: DataModel, formulas: QuestionFormulas): Asked[] {
  const own = unlabeled(formulas);
  return Object.keys(own).map((name) => ({
    document: model,
    question: { measures: [name], columns: withUsed(own, name) },
  }));
}

/** That one and those it uses, also through others. */
function withUsed(formulas: QuestionFormulas, name: string): QuestionFormulas {
  const found: QuestionFormulas = {};
  const pending = [name];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const one = formulas[next];
    if (one === undefined || Object.hasOwn(found, next)) continue;
    found[next] = one;
    pending.push(...namesIn(one.formula).measures.map((used) => used.name));
  }
  return found;
}

/** How a measure being written goes over time: from its last dates back. */
export const formulaByDate = (
  { document, question }: Asked,
  {
    dimension,
    level,
    columns,
  }: Required<AskedCut> & { readonly columns?: ModelQuestion["columns"] },
  count: number,
): Asked => ({
  document,
  question: {
    ...question,
    columns: { ...question.columns, ...columns },
    by: [{ dimension, level }],
    sort: [{ field: dimension, direction: "desc" }],
    limit: { count, rest: false },
  },
});

/** How many bars are drawn: of names, the others go together; of dates, the last ones. */
export const TEST_BARS = { names: 8, ordered: 12, dates: 12 } as const;

/**
 * A measure by a cut. Those of a date come from the last one back, and those that go by another column,
 * as it says (ADR 0462); the others, from the largest.
 */
export function measureBy(model: DataModel, measure: string, cut: AskedCut): Asked {
  const dated = cut.level !== undefined;
  const ordered = model.dimensions[cut.dimension]?.orderBy !== undefined;
  return {
    document: model,
    question: {
      measures: [measure],
      by: [cut],
      sort: [
        dated || ordered
          ? { field: cut.dimension, direction: dated ? "desc" : "asc" }
          : { field: measure, direction: "desc" },
      ],
      limit: {
        count: TEST_BARS[dated ? "dates" : ordered ? "ordered" : "names"],
        rest: !dated,
      },
    },
  };
}

// ── A join ─────────────────────────────────────────────────────────────────────────────

/** The keys that find nothing, before gathering the others. */
export const ORPHANS = 20;
/** The keys that do find their row, as an example. */
export const MATCHES = 6;

export interface JoinAsked {
  readonly rows: string;
  /** The keys of the side whose rows are counted, in the order of the join. */
  readonly from: readonly string[];
  /** What the other side brings to say which row it is. */
  readonly brings: readonly string[];
  readonly total: Asked;
  readonly orphans: Asked;
  readonly matches: Asked;
}

/**
 * How many rows of a join find their match, which ones do not, and what the ones that do bring.
 * `shown`: the columns of the other table that say which row it is.
 */
export function joinAsked(
  model: DataModel,
  name: string | null,
  relation: DataModelRelation,
  shown: readonly string[],
): JoinAsked {
  // One that is only offered goes in to be tried.
  const own = name ?? nameFor(`${relation.from}_${relation.to}_try`, relationNames(model));
  const cut = (table: string, column: string) => ({ table, column });
  const from = relation.on.map((_, at) => `from_${at}`);
  const to = relation.on.map((_, at) => `to_${at}`);
  const brings = shown.map((_, at) => `brings_${at}`);
  const rows = "matched_rows";
  const document: DataModel = {
    ...onlyTables(model),
    relations: { ...model.relations, [own]: relation },
    dimensions: Object.fromEntries([
      ...relation.on.map((pair, at) => [`from_${at}`, cut(relation.from, pair.from)] as const),
      ...relation.on.map((pair, at) => [`to_${at}`, cut(relation.to, pair.to)] as const),
      ...shown.map((column, at) => [`brings_${at}`, cut(relation.to, column)] as const),
    ]),
    measures: { [rows]: countOf(model, relation.from) },
  };
  const by = from.map((dimension) => ({ dimension }));
  const first = to[0] ?? "";
  const most = [{ field: rows, direction: "desc" as const }];
  const shared = { measures: [rows], relations: [own] };
  return {
    rows,
    from,
    brings,
    total: { document, question: { measures: [rows] } },
    orphans: {
      document,
      question: {
        ...shared,
        by,
        filters: [{ field: first, op: "is_null" }],
        sort: most,
        limit: { count: ORPHANS, rest: true },
      },
    },
    matches: {
      document,
      question: {
        ...shared,
        by: [...by, ...brings.map((dimension) => ({ dimension }))],
        filters: [{ field: first, op: "not_null" }],
        sort: most,
        limit: { count: MATCHES, rest: false },
      },
    },
  };
}

/** The relations and the other dates of a table are asked by name: they share names. */
export function relationNames(model: DataModel): Set<string> {
  return new Set([
    ...Object.keys(model.relations),
    ...Object.values(model.tables).flatMap((table) =>
      table.kind === "rows" ? Object.keys(table.otherDates ?? {}) : [],
    ),
  ]);
}

// ── A column ───────────────────────────────────────────────────────────────────────────

const NUMBERS: readonly DatasetColumnType[] = ["integer", "decimal", "float"];
export const isNumber = (type: DatasetColumnType): boolean => NUMBERS.includes(type);

export type ColumnAsked =
  | { readonly kind: "spread"; readonly asked: Asked }
  | { readonly kind: "values"; readonly rows: string; readonly asked: Asked }
  /** Of what cannot be told apart (a JSON), only how many rows bring it. */
  | { readonly kind: "count"; readonly asked: Asked };

/** The measures of the three figures of a column of numbers. */
export const SPREAD = ["lowest", "average", "highest"] as const;

/** What a column brings: from which number to which, or its most frequent values, or its dates. */
export function columnAsked(
  model: DataModel,
  table: string,
  column: { readonly name: string; readonly type: DatasetColumnType },
): ColumnAsked {
  const base = onlyTables(model);
  const photo = model.tables[table]?.kind === "snapshot" ? { overTime: "last" as const } : {};
  const summary = (agg: "min" | "max" | "avg" | "count"): DataModelMeasure => ({
    table,
    value: { kind: "aggregate", agg, column: column.name },
    ...photo,
  });
  if (isNumber(column.type)) {
    return {
      kind: "spread",
      asked: {
        document: {
          ...base,
          measures: { lowest: summary("min"), average: summary("avg"), highest: summary("max") },
        },
        question: { measures: SPREAD },
      },
    };
  }
  if (column.type === "json" || column.type === "binary") {
    return {
      kind: "count",
      asked: {
        document: { ...base, measures: { filled: summary("count") } },
        question: { measures: ["filled"] },
      },
    };
  }
  const rows = "value_rows";
  const orderBy = dataModelOrderOf(model, table, column.name);
  const dated = column.type === "date" || column.type === "datetime";
  const date: { date?: DataModelDateKind } = dated
    ? { date: dataModelDateKinds(model)(table, column.name) ?? "local" }
    : {};
  const document: DataModel = {
    ...base,
    dimensions: {
      each_value: {
        table,
        column: column.name,
        ...date,
        ...(orderBy === undefined ? {} : { orderBy }),
      },
    },
    measures: { [rows]: countOf(model, table) },
  };
  return {
    kind: "values",
    rows,
    asked: measureBy(document, rows, {
      dimension: "each_value",
      ...(dated ? { level: "month" } : {}),
    }),
  };
}

// ── What is broken ─────────────────────────────────────────────────────────────────────

/** What would be left pointing at nothing: the measures that look at a set, and the sets of a measure. */
const usesOf = (model: DataModel, section: "measures" | "sets", name: string) =>
  section === "sets"
    ? usesOfSet(model, name)
    : usesOfMeasure(model, name).filter((use) => use.kind === "set");

/** Takes out of the model what depends on a piece, and the piece. */
function without(model: DataModel, section: ProblemSection, name: string): DataModel {
  if (section === "relations") return removeRelation(model, name);
  if (section === "measures" || section === "sets") {
    return usesOf(model, section, name).reduce(
      (left, use) => without(left, use.kind === "set" ? "sets" : "measures", use.name),
      section === "sets" ? removeSet(model, name) : removeMeasure(model, name),
    );
  }
  if (section === "hierarchies") {
    const { [name]: _gone, ...hierarchies } = model.hierarchies;
    return { ...model, hierarchies };
  }
  if (section === "dimensions") {
    return usesOfDimension(model, name).reduce(
      (left, use) =>
        use.kind === "hierarchy"
          ? without(left, "hierarchies", use.name)
          : use.kind === "set"
            ? without(left, "sets", use.name)
            : left,
      removeDimension(model, name),
    );
  }
  if (section !== "tables") return model;
  const places = {
    relation: "relations",
    dimension: "dimensions",
    measure: "measures",
    set: "sets",
  } as const;
  return usesOfTable(model, name).reduce(
    (left, { kind, name: used }) => {
      if (kind === "calendar" || kind === "rates") return without(left, "document", used);
      return kind === "hierarchy" ? left : without(left, places[kind], used);
    },
    removeTable(model, name),
  );
}

/**
 * The model without what the server said is wrong with it, to show the figures of the rest. One that
 * depended on what was taken out is said the next time: it is asked again a few times and no more.
 */
export function withoutBroken(
  model: DataModel,
  problems: readonly { readonly path: string }[],
): DataModel {
  let left = model;
  for (const { path } of problems) {
    const { section, name } = problemPlace(path);
    if (name !== null) left = without(left, section, name);
    else if (section === "time") {
      const { time: _time, ...rest } = left;
      left = rest;
    } else if (section === "rates") {
      const { rates: _rates, ...rest } = left;
      left = rest;
    } else if (section === "openTables") left = { ...left, openTables: [] };
  }
  return left;
}

/** The measures whose name is not taken by anything that is asked for. */
export const freeName = (model: DataModel, label: string): string =>
  nameFor(label, askedNames(model));

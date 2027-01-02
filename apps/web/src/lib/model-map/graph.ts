/**
 * The map of a model (ADR 0360), read from its document: its tables with the columns it uses, how
 * they join, the measures with what each one reads, and the pages that ask for them. What is drawn
 * comes out of here; where each thing ends up on screen is measured by whoever draws it.
 */
import type { DatasetColumnType } from "@mixto/core";
import {
  type DataModel,
  type DataModelRelation,
  dataModelMeasureColumns,
  dataModelMeasureRowTables,
} from "@mixto/core/data-model";
import { type RelationSuggestion, suggestRelations } from "@/lib/model-editor/document";
import type { EditorDataset } from "@/lib/page-editor/model";
import type { ModelPage } from "./pages";

export interface MapColumn {
  readonly name: string;
  readonly label: string;
  readonly type: DatasetColumnType;
  /** It joins this table with another one. */
  readonly joins: boolean;
  /** The model names it and its table no longer brings it. */
  readonly missing: boolean;
  /** It is kept from everyone. */
  readonly hidden: boolean;
}

export interface MapTable {
  readonly name: string;
  readonly title: string;
  /** `null`: it is not there anymore, or whoever looks cannot use it. */
  readonly dataset: EditorDataset | null;
  /** The columns the model uses, in the order of the table. */
  readonly used: readonly MapColumn[];
  readonly unused: readonly MapColumn[];
  /** What tells one row from another, by its labels; empty if nobody said it. */
  readonly rowOf: readonly string[];
}

/** A column of a table; without one, the table itself. */
export interface MapEnd {
  readonly table: string;
  readonly column: string | null;
}

export interface MapJoin {
  /** The name of the relation or, if it is only offered, the one of `offeredKey`. */
  readonly key: string;
  readonly from: MapEnd;
  readonly to: MapEnd;
  /** Nobody has accepted it yet. */
  readonly offered: DataModelRelation | null;
}

export interface MapMeasure {
  readonly name: string;
  readonly title: string;
  readonly reads: readonly MapEnd[];
}

/** Who is in the period and in the one it is compared with (ADR 0430). */
export interface MapSet {
  readonly name: string;
  readonly title: string;
  /** Whose values they are; `null` if the model no longer has it. */
  readonly of: MapEnd | null;
  /** The measure each of them has to have. */
  readonly has: string;
}

export interface ModelMap {
  /** The tables others look things up in, and those whose rows are counted. */
  readonly lookups: readonly MapTable[];
  readonly facts: readonly MapTable[];
  readonly joins: readonly MapJoin[];
  readonly measures: readonly MapMeasure[];
  readonly sets: readonly MapSet[];
  readonly pages: readonly ModelPage[];
}

/** What is chosen on the map. */
export type MapChoice =
  | { readonly kind: "measure"; readonly name: string }
  | { readonly kind: "set"; readonly name: string }
  | { readonly kind: "table"; readonly name: string }
  | { readonly kind: "column"; readonly table: string; readonly column: string }
  | { readonly kind: "join"; readonly key: string }
  | { readonly kind: "page"; readonly at: number };

export const endKey = ({ table, column }: MapEnd): string => JSON.stringify(["c", table, column]);
export const measureKey = (name: string): string => JSON.stringify(["m", name]);
export const pageKey = (at: number): string => JSON.stringify(["p", at]);
export const joinKey = (key: string): string => JSON.stringify(["j", key]);
export const readKey = (measure: string, end: MapEnd): string =>
  JSON.stringify(["r", measure, end.table, end.column]);
export const askedKey = (measure: string, page: number): string =>
  JSON.stringify(["u", measure, page]);

/** What a page asks of a table on its own, without a measure in between. */
export const directKey = (page: number, end: MapEnd): string =>
  JSON.stringify(["d", page, end.table, end.column]);

/** What a join that is only offered is known by. */
export const offeredKey = ({
  from,
  to,
  on,
}: Pick<DataModelRelation, "from" | "to" | "on">): string =>
  `? ${JSON.stringify([from, to, on[0]?.from, on[0]?.to])}`;

/** A join by two columns that are called the same, as it would be in the model. */
const sameNamed = ({ from, to, column }: RelationSuggestion): DataModelRelation => ({
  from,
  to,
  on: [{ from: column, to: column }],
  cardinality: "many_to_one",
  default: false,
});

export type DatasetsById = ReadonlyMap<string, EditorDataset>;

export const datasetOfTable = (
  model: DataModel,
  datasets: DatasetsById,
  table: string,
): EditorDataset | null => datasets.get(model.tables[table]?.datasetId.toLowerCase() ?? "") ?? null;

/** The columns of each table the model names, whatever for, and those its pages ask for. */
function namedColumns(
  model: DataModel,
  pages: readonly ModelPage[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const named = new Map<string, Set<string>>();
  const add = (table: string, column: string) => {
    const columns = named.get(table) ?? new Set();
    named.set(table, columns.add(column));
  };
  for (const [name, table] of Object.entries(model.tables)) {
    for (const column of table.key ?? []) add(name, column);
    if (table.date) add(name, table.date.column);
    if (table.kind === "rows") {
      for (const date of Object.values(table.otherDates ?? {})) add(name, date.column);
    }
  }
  for (const { from, to, on, validity } of Object.values(model.relations)) {
    for (const pair of on) {
      add(from, pair.from);
      add(to, pair.to);
    }
    if (validity) {
      add(to, validity.since);
      add(to, validity.until);
      add(from, validity.at.column);
    }
  }
  for (const { table, column, orderBy } of Object.values(model.dimensions)) {
    add(table, column);
    if (orderBy !== undefined) add(table, orderBy);
  }
  for (const { table, column } of pages.flatMap((one) => one.reads ?? [])) {
    if (column !== null && model.tables[table] !== undefined) add(table, column);
  }
  for (const name of Object.keys(model.measures)) {
    for (const { table, column } of dataModelMeasureColumns(model, name) ?? []) add(table, column);
  }
  return named;
}

/** What a measure reads: its columns and, of what only counts rows, the table. */
function readsOf(model: DataModel, measure: string): MapEnd[] {
  const columns = dataModelMeasureColumns(model, measure) ?? [];
  const tables = new Set(columns.map((one) => one.table));
  const counted = (dataModelMeasureRowTables(model, measure) ?? []).filter(
    (table) => !tables.has(table),
  );
  return [...columns, ...counted.map((table) => ({ table, column: null }))];
}

/**
 * The tables of the lookup side, each one under the one that leads to it, so that a chain of joins
 * reads from top to bottom.
 */
function inOrder(
  facts: readonly string[],
  lookups: ReadonlySet<string>,
  joins: readonly MapJoin[],
) {
  const placed = new Set<string>();
  const follow = (table: string) => {
    for (const { from, to } of joins) {
      if (from.table !== table || placed.has(to.table) || !lookups.has(to.table)) continue;
      placed.add(to.table);
      follow(to.table);
    }
  };
  for (const table of facts) follow(table);
  return [...placed, ...[...lookups].filter((one) => !placed.has(one))];
}

/**
 * `order`: tables and measures go by their name. Saving does not keep the order of the document, and
 * the map does not move because of it.
 */
export function modelMap(
  model: DataModel,
  datasets: DatasetsById,
  pages: readonly ModelPage[],
  order: Intl.Collator,
  /**
   * The joins that are offered: the ones that were counted or, with `null`, by the names of the
   * columns. Without any, only those somebody accepted.
   */
  { offers = null }: { readonly offers?: readonly DataModelRelation[] | null } = {},
): ModelMap {
  const columnsOf = (table: string) => datasetOfTable(model, datasets, table)?.columns ?? [];
  const joins: MapJoin[] = [
    ...Object.entries(model.relations).map(
      ([key, { from, to, on }]): MapJoin => ({
        key,
        from: { table: from, column: on[0]?.from ?? null },
        to: { table: to, column: on[0]?.to ?? null },
        offered: null,
      }),
    ),
    ...(offers ?? suggestRelations(model, columnsOf).map(sameNamed)).map(
      (one): MapJoin => ({
        key: offeredKey(one),
        from: { table: one.from, column: one.on[0]?.from ?? null },
        to: { table: one.to, column: one.on[0]?.to ?? null },
        offered: one,
      }),
    ),
  ];
  const named = namedColumns(model, pages);
  const joining = new Set(
    [
      ...joins.flatMap(({ from, to }) => [from, to]),
      ...Object.values(model.relations).flatMap(({ from, to, on }) =>
        on.flatMap((pair) => [
          { table: from, column: pair.from },
          { table: to, column: pair.to },
        ]),
      ),
    ].map(endKey),
  );
  const titleOf = (name: string): string =>
    model.tables[name]?.label ?? datasetOfTable(model, datasets, name)?.name ?? name;
  const tableOf = (name: string): MapTable => {
    const dataset = datasetOfTable(model, datasets, name);
    const table = model.tables[name];
    const known = (dataset?.columns ?? []).map(
      (column): MapColumn => ({
        name: column.name,
        label: column.label ?? column.name,
        type: column.type,
        joins: joining.has(endKey({ table: name, column: column.name })),
        missing: false,
        hidden: column.hidden === true,
      }),
    );
    const names = new Set(known.map((one) => one.name));
    const uses = named.get(name) ?? new Set();
    const isUsed = (one: MapColumn) => uses.has(one.name) || one.joins;
    const lost = [...uses].filter((one) => !names.has(one));
    return {
      name,
      title: titleOf(name),
      dataset,
      used: [
        ...known.filter(isUsed),
        ...lost.map(
          (one): MapColumn => ({
            name: one,
            label: one,
            type: "text",
            joins: joining.has(endKey({ table: name, column: one })),
            missing: true,
            hidden: false,
          }),
        ),
      ],
      unused: known.filter((one) => !isUsed(one)),
      rowOf: (table?.key ?? []).map((key) => known.find((one) => one.name === key)?.label ?? key),
    };
  };
  const all = Object.keys(model.tables).sort(
    (a, b) => order.compare(titleOf(a), titleOf(b)) || order.compare(a, b),
  );
  const looked = new Set(joins.map(({ to }) => to.table));
  const starts = all.filter((one) => !looked.has(one));
  // If each one leads to another in a circle, none is the start: they all go together.
  const facts = starts.length > 0 ? starts : all;
  const lookups = new Set(all.filter((one) => !facts.includes(one)));
  return {
    lookups: inOrder(facts, lookups, joins).map(tableOf),
    facts: facts.map(tableOf),
    joins,
    measures: Object.entries(model.measures)
      .map(([name, measure]) => ({
        name,
        title: measure.label ?? name,
        reads: readsOf(model, name),
      }))
      .sort((a, b) => order.compare(a.title, b.title) || order.compare(a.name, b.name)),
    sets: Object.entries(model.sets ?? {}).map(([name, { label, dimension, has }]): MapSet => {
      const cut = model.dimensions[dimension];
      return {
        name,
        title: label ?? name,
        of: cut === undefined ? null : { table: cut.table, column: cut.column },
        has,
      };
    }),
    pages,
  };
}

/** What lights up with what is chosen: itself, what it comes from and what uses it. */
export function litBy(map: ModelMap, choice: MapChoice | null): ReadonlySet<string> {
  const lit = new Set<string>();
  if (choice === null) return lit;
  const table = (name: string) => lit.add(endKey({ table: name, column: null }));
  const end = (one: MapEnd) => {
    table(one.table);
    lit.add(endKey(one));
  };
  const join = (one: MapJoin) => {
    lit.add(joinKey(one.key));
    end(one.from);
    end(one.to);
  };
  const pagesOf = (measure: string) => {
    map.pages.forEach((page, at) => {
      if (!page.measures.includes(measure)) return;
      lit.add(pageKey(at));
      lit.add(askedKey(measure, at));
    });
  };
  /** The pages that ask that of a table on their own. */
  const directTo = (asked: (one: MapEnd) => boolean) => {
    map.pages.forEach((page, at) => {
      for (const one of page.reads ?? []) {
        if (!asked(one)) continue;
        lit.add(pageKey(at));
        lit.add(directKey(at, one));
      }
    });
  };
  const measure = (one: MapMeasure, reads: readonly MapEnd[]) => {
    lit.add(measureKey(one.name));
    for (const read of reads) {
      lit.add(readKey(one.name, read));
      end(read);
    }
  };
  /** Whatever reads that, with a measure in between or without it. */
  const usersOf = (asked: (one: MapEnd) => boolean) => {
    for (const one of map.measures) {
      const reads = one.reads.filter(asked);
      if (reads.length === 0) continue;
      measure(one, reads);
      pagesOf(one.name);
    }
    directTo(asked);
  };
  switch (choice.kind) {
    case "measure":
      for (const one of map.measures) {
        if (one.name !== choice.name) continue;
        measure(one, one.reads);
        pagesOf(one.name);
      }
      break;
    case "set": {
      const set = map.sets.find((one) => one.name === choice.name);
      const has = map.measures.find((one) => one.name === set?.has);
      if (set?.of) end(set.of);
      if (has !== undefined) measure(has, has.reads);
      break;
    }
    case "table":
      table(choice.name);
      // Of what only counts its rows, the table is what is asked for.
      usersOf((one) => one.table === choice.name && one.column === null);
      break;
    case "column": {
      end(choice);
      const same = (one: MapEnd) => one.table === choice.table && one.column === choice.column;
      for (const one of map.joins) if (same(one.from) || same(one.to)) join(one);
      usersOf(same);
      break;
    }
    case "join":
      for (const one of map.joins) if (one.key === choice.key) join(one);
      break;
    case "page": {
      const page = map.pages[choice.at];
      if (page === undefined) break;
      lit.add(pageKey(choice.at));
      for (const one of map.measures) {
        if (!page.measures.includes(one.name)) continue;
        measure(one, one.reads);
        lit.add(askedKey(one.name, choice.at));
      }
      for (const one of page.reads ?? []) {
        lit.add(directKey(choice.at, one));
        end(one);
      }
    }
  }
  return lit;
}

/** Whether what was chosen is still there after a change of the model. */
export function stillThere(map: ModelMap, choice: MapChoice): boolean {
  const tables = [...map.lookups, ...map.facts];
  switch (choice.kind) {
    case "measure":
      return map.measures.some((one) => one.name === choice.name);
    case "set":
      return map.sets.some((one) => one.name === choice.name);
    case "table":
      return tables.some((one) => one.name === choice.name);
    case "column":
      return tables.some(
        (one) =>
          one.name === choice.table &&
          [...one.used, ...one.unused].some((column) => column.name === choice.column),
      );
    case "join":
      return map.joins.some((one) => one.key === choice.key);
    case "page":
      return map.pages[choice.at] !== undefined;
  }
}

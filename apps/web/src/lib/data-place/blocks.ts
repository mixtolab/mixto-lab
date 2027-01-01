/**
 * How the one place for data is laid out (ADR 0389): a block for each model with its tables under
 * those that lead to them, and one with those of no model. What is searched stays where it is, with
 * what matches first.
 */
import type { DataModel } from "@mixto/core/data-model";
import { type MapMeasure, type MapTable, type ModelMap, modelMap } from "@/lib/model-map/graph";
import type { EditorDataset } from "@/lib/page-editor/model";
import { plainText } from "@/lib/plain-text";
import type { Place, PlaceModel, PlaceTable } from "./place";

export interface PlaceColumn {
  readonly name: string;
  readonly label: string;
  /** It is what was searched. */
  readonly found: boolean;
}

export interface PlaceRow {
  readonly key: string;
  readonly title: string;
  /** What it is called inside of its model; `null` if it is in none. */
  readonly inModel: string | null;
  /** `null`: the model names it and it is not there anymore. */
  readonly table: PlaceTable | null;
  readonly rowOf: readonly string[];
  readonly columns: readonly PlaceColumn[];
  /** It was found by something that is not seen in its line. */
  readonly by: "description" | "query" | null;
  /** The columns that no longer come. */
  readonly lost: readonly string[];
  /** The table it hangs from; `null` if it is a start or they are not drawn joined. */
  readonly under: string | null;
  /** For each step from the edge to it, whether the line goes on below. */
  readonly lines: readonly boolean[];
  /** What it also joins with, that hangs from another one. */
  readonly also: readonly string[];
  /** Nothing joins it with the others of its model, which are joined. */
  readonly alone: boolean;
}

export interface PlaceBlock {
  /** `null`: the tables of no model. */
  readonly model: PlaceModel | null;
  readonly measures: readonly MapMeasure[];
  readonly rows: readonly PlaceRow[];
  /** What its model has none of; what is left out by what is chosen does not count. */
  readonly without: "tables" | "measures" | null;
}

export interface PlaceFilter {
  readonly search: string;
  readonly source: string | null;
  readonly folder: string | null;
  /** Only what has something wrong. */
  readonly problems: boolean;
  /** The tables whose query has what is searched: the server knows it. */
  readonly inQuery: ReadonlySet<string>;
}

/** How many figures a block shows: those that pages ask for the most go first. */
export const FIGURES = 4;

const columnsOf = (
  columns: readonly { name: string; label: string | null }[],
  wanted: string,
): PlaceColumn[] => {
  const all = columns.map(({ name, label }) => ({
    name,
    label: label ?? name,
    found: wanted !== "" && [name, label ?? ""].some((one) => plainText(one).includes(wanted)),
  }));
  return [...all.filter((one) => one.found), ...all.filter((one) => !one.found)];
};

/** The columns that still come. */
const comes = (table: PlaceTable | null) =>
  (table?.columns ?? []).filter(({ name }) => !table?.lost.some((one) => one.name === name));

export const asDataset = (table: PlaceTable): EditorDataset => ({
  id: table.id,
  name: table.name,
  columns: table.columns ?? [],
  parameters: [],
  source: table.source,
});

interface Step {
  readonly table: MapTable;
  readonly under: string | null;
  readonly lines: readonly boolean[];
  readonly also: readonly string[];
}

/** The tables of a model, each one under the first that leads to it. */
export function inTree(map: ModelMap): Step[] {
  const tables = new Map([...map.facts, ...map.lookups].map((one) => [one.name, one]));
  const leads = new Map<string, string[]>();
  const looked = new Set<string>();
  for (const { from, to, offered } of map.joins) {
    if (offered !== null || from.table === to.table || !tables.has(to.table)) continue;
    const known = leads.get(from.table) ?? [];
    leads.set(from.table, known.includes(to.table) ? known : [...known, to.table]);
    looked.add(to.table);
  }
  const placed = new Set<string>();
  const hang = (name: string): string[] => {
    const below = (leads.get(name) ?? []).filter((one) => !placed.has(one));
    for (const one of below) placed.add(one);
    return below;
  };
  const steps: Step[] = [];
  const titleOf = (name: string) => tables.get(name)?.title ?? name;
  const place = (name: string, under: string | null, lines: readonly boolean[]) => {
    const table = tables.get(name);
    if (table === undefined) return;
    const below = hang(name);
    const also = (leads.get(name) ?? []).filter((one) => !below.includes(one)).map(titleOf);
    steps.push({ table, under, lines, also });
    below.forEach((one, at) => {
      place(one, titleOf(name), [...lines, at < below.length - 1]);
    });
  };
  // Those nothing leads to are the starts; of the ones that lead to each other in a circle, the first.
  const starts = [...tables.keys()].filter((one) => !looked.has(one));
  for (const name of [...starts, ...tables.keys()]) {
    if (placed.has(name)) continue;
    placed.add(name);
    place(name, null, []);
  }
  return steps;
}

export type PlaceMaps = ReadonlyMap<string, ModelMap>;

/** The map of each model that can be seen. It is made once: what is searched does not change it. */
export function placeMaps({ tables, models }: Place, order: Intl.Collator): PlaceMaps {
  const datasets = new Map(tables.map((one) => [one.id.toLowerCase(), asDataset(one)]));
  return new Map(
    models.flatMap(({ id, document }) =>
      document === null ? [] : [[id, modelMap(document, datasets, [], order)]],
    ),
  );
}

export function placeBlocks(
  { sources, tables, models }: Place,
  maps: PlaceMaps,
  filter: PlaceFilter,
  order: Intl.Collator,
): PlaceBlock[] {
  const wanted = plainText(filter.search.trim());
  const matches = (text: string) => wanted === "" || plainText(text).includes(wanted);
  const known = new Map(tables.map((one) => [one.id.toLowerCase(), one]));
  const narrowed = filter.source !== null || filter.folder !== null || filter.problems;
  const down = new Set(sources.flatMap((one) => (one.test?.ok === false ? [one.id] : [])));
  const isWrong = ({ table, lost }: Pick<PlaceRow, "table" | "lost">) =>
    table === null ||
    lost.length > 0 ||
    table.state !== "ok" ||
    // What is saved is still read while its source does not answer.
    (!table.saved && table.sources.some((one) => down.has(one)));
  const stays = (table: PlaceTable | null) =>
    (filter.source === null || table?.sources.includes(filter.source) === true) &&
    (filter.folder === null || table?.folder === filter.folder);
  const used = new Set<string>();

  /** `false`: it does not have what is searched. */
  const foundBy = (
    table: PlaceTable | null,
    title: string,
    columns: readonly PlaceColumn[],
  ): PlaceRow["by"] | false => {
    if (matches(title) || matches(table?.name ?? "") || columns.some((one) => one.found))
      return null;
    if (matches(table?.description ?? "")) return "description";
    return table !== null && filter.inQuery.has(table.id) ? "query" : false;
  };

  const ofModel = (model: PlaceModel): PlaceBlock | null => {
    const document: DataModel | null = model.document;
    const map = maps.get(model.id);
    if (document === null || map === undefined) {
      return !narrowed && matches(model.name)
        ? { model, measures: [], rows: [], without: "tables" }
        : null;
    }
    const joined = new Set(
      map.joins.flatMap((one) => (one.offered ? [] : [one.from.table, one.to.table])),
    );
    const steps = inTree(map);
    const whole = matches(model.name);
    const rows = steps.flatMap(({ table, under, lines, also }): PlaceRow[] => {
      const id = document.tables[table.name]?.datasetId.toLowerCase() ?? "";
      used.add(id);
      const found = known.get(id) ?? null;
      const columns = columnsOf(comes(found), wanted);
      const by = whole ? null : foundBy(found, table.title, columns);
      if (!stays(found) || by === false) return [];
      const lost = table.used.filter((one) => one.missing).map((one) => one.label);
      return [
        {
          key: `${model.id} ${table.name}`,
          title: table.title,
          inModel: table.name,
          table: found,
          rowOf: table.rowOf,
          columns,
          by,
          lost:
            found === null || found.columns === null
              ? []
              : [...new Set([...lost, ...found.lost.map((one) => one.label)])],
          under,
          lines,
          also,
          alone: joined.size > 0 && !joined.has(table.name),
        },
      ].filter((one) => !filter.problems || isWrong(one));
    });
    const asked = (one: MapMeasure) => model.asked[one.name] ?? 0;
    const measures = narrowed
      ? []
      : map.measures
          .filter((one) => whole || matches(one.title))
          .sort((a, b) => asked(b) - asked(a))
          .slice(0, FIGURES);
    if (rows.length === 0 && measures.length === 0 && (narrowed || !whole)) return null;
    // With some of them left out, what each one hangs from may not be in sight.
    const loose = rows.length < steps.length;
    return {
      model,
      measures,
      without: steps.length === 0 ? "tables" : map.measures.length === 0 ? "measures" : null,
      rows: loose ? rows.map((one) => ({ ...one, under: null, lines: [], also: [] })) : rows,
    };
  };

  const blocks = [...models]
    .sort((a, b) => b.pages.total - a.pages.total || order.compare(a.name, b.name))
    .flatMap((model) => ofModel(model) ?? []);
  const rows = tables
    .filter((one) => !used.has(one.id.toLowerCase()) && stays(one))
    .sort((a, b) => order.compare(a.name, b.name))
    .flatMap((table): PlaceRow[] => {
      const columns = columnsOf(comes(table), wanted);
      const by = foundBy(table, table.name, columns);
      if (by === false) return [];
      return [
        {
          key: table.id,
          title: table.name,
          inModel: null,
          table,
          rowOf: [],
          columns,
          by,
          lost: table.lost.map((one) => one.label),
          under: null,
          lines: [],
          also: [],
          alone: false,
        },
      ].filter((one) => !filter.problems || isWrong(one));
    });
  return rows.length > 0 ? [...blocks, { model: null, measures: [], rows, without: null }] : blocks;
}

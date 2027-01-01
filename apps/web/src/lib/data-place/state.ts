/** How what there is stands (ADR 0389). It only says what is known: nobody is asked for it. */
import type { PlaceMaps } from "./blocks";
import type { Place, PlaceModel, PlaceSource, PlaceTable } from "./place";

export type PlaceProblem =
  /** The last time it was tested it did not answer. */
  | { readonly kind: "source"; readonly source: PlaceSource; readonly tables: number }
  | { readonly kind: "lost" | "failed" | "late"; readonly table: PlaceTable }
  /** The model names a table that is not there anymore. */
  | {
      readonly kind: "gone";
      readonly model: string;
      readonly name: string;
      readonly table: string;
    }
  /** The model uses a column its table no longer brings. */
  | {
      readonly kind: "missing";
      readonly model: string;
      readonly name: string;
      readonly table: string;
      readonly column: string;
    };

export const tablesOf = (tables: readonly PlaceTable[], source: string): PlaceTable[] =>
  tables.filter((one) => one.sources.includes(source));

type TablesById = ReadonlyMap<string, PlaceTable>;

/** What is wrong with a model because of its tables: those that are gone, and the columns it misses. */
function brokenIn({ id, name, document }: PlaceModel, maps: PlaceMaps, known: TablesById) {
  const map = maps.get(id);
  return [...(map?.facts ?? []), ...(map?.lookups ?? [])].flatMap((one): PlaceProblem[] => {
    const table = known.get(document?.tables[one.name]?.datasetId.toLowerCase() ?? "");
    const about = { model: id, name, table: one.title };
    if (table === undefined) return [{ kind: "gone", ...about }];
    // Of one whose columns are not known, nothing is said.
    if (table.columns === null) return [];
    return one.used
      .filter((column) => column.missing)
      .map((column) => ({ kind: "missing", ...about, column: column.label }));
  });
}

export function placeProblems({ sources, tables, models }: Place, maps: PlaceMaps): PlaceProblem[] {
  const known: TablesById = new Map(tables.map((one) => [one.id.toLowerCase(), one]));
  const down = sources.flatMap((source) =>
    source.test?.ok === false
      ? [{ kind: "source" as const, source, tables: tablesOf(tables, source.id).length }]
      : [],
  );
  // First what is seen to be wrong in more places.
  return [
    ...down.filter((one) => one.tables > 0),
    ...models.flatMap((model) => brokenIn(model, maps, known)),
    ...tables.flatMap((table): PlaceProblem[] =>
      table.lost.length > 0 ? [{ kind: "lost", table }] : [],
    ),
    ...(["failed", "late"] as const).flatMap((kind) =>
      tables.flatMap((table): PlaceProblem[] => (table.state === kind ? [{ kind, table }] : [])),
    ),
    ...down.filter((one) => one.tables === 0),
  ];
}

export type Age =
  | { readonly kind: "live" }
  /** Of several copies, the oldest one: nothing seen of it is from before. */
  | { readonly kind: "read"; readonly at: string }
  /** It is saved, and it has not been read yet. */
  | { readonly kind: "unread" }
  | { readonly kind: "none" };

export function ageOf(tables: readonly Pick<PlaceTable, "saved" | "readAt">[]): Age {
  if (tables.length === 0) return { kind: "none" };
  const saved = tables.filter((one) => one.saved);
  if (saved.length === 0) return { kind: "live" };
  const read = saved.flatMap((one) => (one.readAt === null ? [] : [one.readAt])).sort();
  const [oldest] = read;
  return oldest === undefined ? { kind: "unread" } : { kind: "read", at: oldest };
}

/** The folders there are, each one with how many tables it has. */
export function foldersOf(
  tables: readonly PlaceTable[],
  order: Intl.Collator,
): { readonly name: string; readonly tables: number }[] {
  const count = new Map<string, number>();
  for (const { folder } of tables) {
    if (folder !== null) count.set(folder, (count.get(folder) ?? 0) + 1);
  }
  return [...count]
    .map(([name, total]) => ({ name, tables: total }))
    .sort((a, b) => order.compare(a.name, b.name));
}

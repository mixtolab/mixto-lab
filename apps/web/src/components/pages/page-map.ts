"use client";

/**
 * Where each figure of a page comes from (ADR 0371): the tables, what is measured in them and the
 * charts of this page, over the same map a model has. It also says which charts use a piece of data.
 */
import { type DataModel, emptyDataModel } from "@mixto/core/data-model";
import { useLocale } from "next-intl";
import { useMemo } from "react";
import {
  directKey,
  endKey,
  litBy,
  type MapChoice,
  type ModelMap,
  measureKey,
  modelMap,
  pageKey,
  readKey,
} from "@/lib/model-map/graph";
import { type ChartData, chartsData, looseTable } from "@/lib/page-editor/chart-data";
import type { DataGroup, DataRow } from "@/lib/page-editor/data-list";
import type { EditorDataset, EditorModel } from "@/lib/page-editor/model";
import type { DataDesk } from "./data-desk";

export interface PageMap {
  readonly map: ModelMap;
  /** The charts at the end of the map, in its order. */
  readonly charts: readonly ChartData[];
}

/** The tables a page reads on their own, as a model that only has them. */
const looseModel = (datasets: Iterable<EditorDataset>): DataModel => ({
  ...emptyDataModel(),
  tables: Object.fromEntries(
    [...datasets].map((one) => [looseTable(one.id), { kind: "rows", datasetId: one.id }]),
  ),
});

/**
 * What the page uses goes first, and the rest stays as it was: in a model with many tables, what a
 * chart comes from is not looked for among those it does not touch.
 */
export function usedFirst(map: ModelMap): ModelMap {
  const lit = new Set(map.pages.flatMap((_, at) => [...litBy(map, { kind: "page", at })]));
  const first = <Piece>(pieces: readonly Piece[], keyOf: (piece: Piece) => string) => [
    ...pieces.filter((one) => lit.has(keyOf(one))),
    ...pieces.filter((one) => !lit.has(keyOf(one))),
  ];
  const tableKey = ({ name }: { readonly name: string }) => endKey({ table: name, column: null });
  return {
    ...map,
    facts: first(map.facts, tableKey),
    lookups: first(map.lookups, tableKey),
    measures: first(map.measures, ({ name }) => measureKey(name)),
  };
}

/** `null`: the model is not known yet. */
export function usePageMap(
  { document, types, space, nameOf }: DataDesk,
  { datasets, models }: { datasets: readonly EditorDataset[]; models: readonly EditorModel[] },
  /** What is published of the model that is being seen. */
  published: DataModel | null,
): PageMap | null {
  const locale = useLocale();
  const all = useMemo(
    () => chartsData(document, types, { datasets, models }),
    [document, types, datasets, models],
  );
  const modelId = space.kind === "model" ? space.model.id : null;
  return useMemo(() => {
    const charts = all.filter(({ source }) =>
      source.kind === "model" ? source.model.id === modelId : modelId === null,
    );
    const model =
      modelId === null
        ? looseModel(
            new Set(
              charts.flatMap(({ source }) => (source.kind === "dataset" ? [source.dataset] : [])),
            ),
          )
        : published;
    if (model === null) return null;
    const byId = new Map(datasets.map((one) => [one.id.toLowerCase(), one]));
    const readers = charts.map(({ id, widget, type, measures, reads }) => ({
      id,
      name: nameOf(widget, type),
      measures,
      reads,
    }));
    const order = new Intl.Collator(locale);
    return { charts, map: usedFirst(modelMap(model, byId, readers, order, { offers: [] })) };
  }, [all, modelId, published, datasets, locale, nameOf]);
}

/** What a row of the list is on the map; `null` if it is not there. */
export function placeOf(group: DataGroup, row: DataRow): MapChoice | null {
  if (group.kind === "measures") {
    return row.datum?.kind === "model" ? { kind: "measure", name: row.datum.field.name } : null;
  }
  const table = group.table ?? (group.datasetId === null ? null : looseTable(group.datasetId));
  if (table === null) return null;
  return row.column === null
    ? { kind: "table", name: table }
    : { kind: "column", table, column: row.column };
}

/**
 * Whether what a row of the list says is on the way that is lit. That a table is does not say that
 * its rows are counted: for that, something lit has to count them.
 */
export function isLit({ map }: PageMap, lit: ReadonlySet<string>, place: MapChoice): boolean {
  switch (place.kind) {
    case "measure":
      return lit.has(measureKey(place.name));
    case "column":
      return lit.has(endKey(place));
    case "table": {
      const rows = { table: place.name, column: null };
      return (
        map.measures.some((one) => lit.has(readKey(one.name, rows))) ||
        map.pages.some((_, at) => lit.has(directKey(at, rows)))
      );
    }
    default:
      return false;
  }
}

/** The charts that use that piece of data, on their own or through a measure. */
export function chartsUsing({ map, charts }: PageMap, place: MapChoice): readonly string[] {
  const lit = litBy(map, place);
  return charts.flatMap(({ id }, at) => (lit.has(pageKey(at)) ? [id] : []));
}

"use client";

/** What a piece of data is, where it comes from and, if it cannot be drawn, why and what to do. */
import { useTranslations } from "next-intl";
import { useContext } from "react";
import type { Wanted } from "@/components/data-requests/ask-data";
import { DataGlyph } from "@/components/workbench/data-glyph";
import type { KnownProfile } from "@/lib/column-profile/profiles";
import type { DataGroup, DataRow } from "@/lib/page-editor/data-list";
import type { EditorCalculation, EditorModel, EditorModelField } from "@/lib/page-editor/model";
import { wordsOf } from "@/lib/page-editor/model-words";
import type { Datum } from "@/lib/page-editor/place-field";
import { ColumnBrings, MeasureBrings } from "./column-brings";
import type { DataBrings, PublishedFigures } from "./data-brings";
import type { DataDesk } from "./data-desk";
import { ChangeLink, DataLinks } from "./data-links";

/** A table and a column of a model by the names a person knows them by. */
function namesIn(desk: DataDesk, model: EditorModel, table: string, column: string | null) {
  const own = model.tables?.find((one) => one.name === table);
  const group = desk.groups.find((one) => one.table === table);
  const row = group?.rows.find((one) => one.column === column);
  return { table: own?.label ?? group?.label ?? table, column: row?.label ?? column };
}

/** How a measure is calculated, in one line; `null` in what is not calculated. */
export function useCalculation(desk: DataDesk) {
  const t = useTranslations("pages.data.cards");
  const gallery = useTranslations("pages.gallery");
  return (model: EditorModel, calculation: EditorCalculation | undefined): string | null => {
    if (calculation === undefined) return null;
    if (calculation.kind === "formula") return wordsOf(model).write(calculation.formula);
    const { table, column } = namesIn(desk, model, calculation.table, calculation.column);
    if (calculation.agg === "count_rows" || column === null) return t("countRows", { table });
    return t("aggregate", { calculation: gallery(`agg.${calculation.agg}`), column, table });
  };
}

/** Where a piece of data comes from, in one line. */
export function DatumOrigin({ desk, datum }: { desk: DataDesk; datum: Datum }) {
  const t = useTranslations("pages.data.cards");
  const calculationOf = useCalculation(desk);
  if (datum.kind === "column") {
    const { dataset, column } = datum;
    return <p>{t("from", { column: column.name, table: dataset.name })}</p>;
  }
  if (datum.kind === "loose") {
    const table = datum.table.label ?? datum.table.name;
    const { column } = datum;
    return (
      <p>
        {column === null ? t("countRows", { table }) : t("from", { column: column.name, table })}
      </p>
    );
  }
  const { field, model } = datum;
  const calculation = calculationOf(model, field.calculation);
  if (calculation !== null) return <p className="break-words">{calculation}</p>;
  const [first] = field.columns ?? [];
  if (first === undefined) return null;
  const { table } = namesIn(desk, model, first.table, first.column);
  return <p>{t("from", { column: first.column, table })}</p>;
}

export function DatumCard({
  desk,
  brings,
  known,
  figures,
  group,
  row,
  apart,
  onDone,
  onTouch,
  onChange,
  onOrigin,
}: {
  desk: DataDesk;
  brings: DataBrings;
  /** What is known of its table; `undefined` if it was not asked for. */
  known: KnownProfile | undefined;
  figures: PublishedFigures;
  group: DataGroup;
  row: DataRow;
  apart: EditorModelField | null;
  onDone: () => void;
  /** Touching one of the measures it is in is touching it in the list. */
  onTouch: (measure: DataRow) => void;
  /** Changes a measure of the page; `null` if it is not one, or one is being written. */
  onChange: (() => void) | null;
  /** Goes to see it on the map; `null` if it is already there. */
  onOrigin: (() => void) | null;
}) {
  const t = useTranslations("pages.data.cards");
  const measure = useTranslations("pages.measure");
  const { space } = desk;
  const model = space.kind === "model" ? space.model : null;
  const description = row.datum?.kind === "model" ? row.datum.field.description : null;
  const own = desk.datasetOf(group.datasetId ?? "")?.columns.find((one) => one.name === row.column);
  /** A column the model does not declare: it can be drawn, and also prepared for everyone. */
  const loose = row.datum?.kind === "loose" && row.column !== null && row.note === null;
  const offers = loose && row.measures === undefined;
  // Whoever cannot change it asks once, whatever it is that is missing.
  const asks = useContext(DataLinks)?.canQuery !== true;
  const change: Wanted =
    offers && group.datasetId !== null && row.column !== null
      ? {
          kind: "change",
          about: { kind: "dataset", id: group.datasetId, part: row.column },
          name: group.label ?? "",
          part: row.label,
        }
      : { kind: "change", about: { kind: "model", id: model?.id ?? "" }, name: model?.name ?? "" };
  return (
    <div className="flex w-64 flex-col gap-2 text-caption text-muted-foreground">
      <p className="text-body font-strong text-foreground">{row.label}</p>
      {row.datum?.kind === "model" && row.column === null ? (
        <MeasureBrings name={row.datum.field.name} figures={figures} />
      ) : null}
      {description === null ? null : <p className="text-foreground">{description}</p>}
      {row.datum?.kind === "model" && row.datum.field.page === true ? (
        <p>{measure("onlyHere")}</p>
      ) : null}
      {row.datum === null ? (
        row.column === null ? null : (
          <p>{t("from", { column: row.column, table: group.label ?? "" })}</p>
        )
      ) : (
        <DatumOrigin desk={desk} datum={row.datum} />
      )}
      {group.kind === "measures" ? null : group.source === null ? (
        group.datasetId === null ? null : (
          <p>{t("fromDatasets")}</p>
        )
      ) : (
        <p>{t("source", { source: group.source.name })}</p>
      )}
      {row.note === null ? null : <p className="text-foreground">{t(row.note)}</p>}
      {apart === null ? null : (
        <p className="text-foreground">{t("separated", { other: apart.label })}</p>
      )}
      {own === undefined || own.hidden || group.datasetId === null ? null : (
        <ColumnBrings brings={brings} datasetId={group.datasetId} known={known} column={own} />
      )}
      {row.measures === undefined ? null : (
        <p className="border-t pt-2 text-foreground">{t("measured")}</p>
      )}
      {row.measures === undefined ? null : (
        <ul className="-mx-2 -mt-1">
          {row.measures.map((measure) => (
            <li key={measure.key}>
              <button
                type="button"
                className="flex min-h-control w-full items-center gap-2 rounded-theme px-2 text-left text-body text-foreground hover:bg-accent hover:text-accent-foreground"
                onClick={() => {
                  onDone();
                  onTouch(measure);
                }}
              >
                <DataGlyph type={measure.type} measure className="text-muted-foreground" />
                <span className="min-w-0 truncate">{measure.label}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1 empty:hidden">
        {onChange === null ? null : (
          <button
            type="button"
            className="font-emphasis text-foreground underline underline-offset-4"
            onClick={onChange}
          >
            {measure("change")}
          </button>
        )}
        {onOrigin === null ? null : (
          <button
            type="button"
            className="font-emphasis text-foreground underline underline-offset-4"
            onClick={onOrigin}
          >
            {t("origin")}
          </button>
        )}
        {offers && model !== null ? (
          <ChangeLink
            to={{
              kind: "model",
              id: model.id,
              place:
                group.table === null
                  ? null
                  : { kind: "table", table: group.table, column: row.column },
            }}
            wanted={change}
            onLeave={onDone}
          >
            {t("offer")}
          </ChangeLink>
        ) : null}
        {apart !== null && model !== null && !(asks && offers) ? (
          <ChangeLink
            to={{
              kind: "model",
              id: model.id,
              place:
                group.table === null ? null : { kind: "table", table: group.table, column: null },
            }}
            wanted={change}
            onLeave={onDone}
          >
            {t("join")}
          </ChangeLink>
        ) : null}
      </div>
    </div>
  );
}

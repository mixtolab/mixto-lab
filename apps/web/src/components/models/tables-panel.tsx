"use client";

import { DATASET_COLUMN_LABEL_MAX_LENGTH, type DatasetColumn, GRANULARITIES } from "@mixto/core";
import { type DataModelTable, dataModelDateKinds } from "@mixto/core/data-model";
import { Button, Select, TextField } from "@mixto/ui";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import {
  isDateColumn,
  nameFor,
  removeTable,
  usesOfTable,
  withDateKind,
} from "@/lib/model-editor/document";
import { workspaceHref } from "@/lib/nav";
import { columnName, datasetOf, Part, type PartProps, titleOf, titlesOf } from "./shared";

/** «Datos»: which datasets are the tables of the model and how each one is read. */
export function TablesPanel({ slug, model, datasets, onChange }: PartProps & { slug: string }) {
  const t = useTranslations("models.data");
  const [chosen, setChosen] = useState("");
  const dataset = datasets.find((one) => one.id === chosen);

  const add = () => {
    if (!dataset) return;
    const name = nameFor(dataset.name, new Set(Object.keys(model.tables)));
    const table: DataModelTable = {
      label: dataset.name.slice(0, DATASET_COLUMN_LABEL_MAX_LENGTH),
      datasetId: dataset.id,
      kind: "rows",
    };
    onChange({ ...model, tables: { ...model.tables, [name]: table } });
    setChosen("");
  };

  return (
    <div className="flex flex-col gap-4">
      <Part title={t("add")} intro={t("intro")}>
        {datasets.length === 0 ? (
          <div className="flex flex-col items-center gap-2 border-t px-4 py-8 text-center">
            <p className="text-muted-foreground">{t("noDatasets")}</p>
            <Link href={workspaceHref(slug, "/datasets")} className="underline">
              {t("goDatasets")}
            </Link>
          </div>
        ) : (
          <div className="flex flex-wrap items-end gap-3 border-t px-4 py-3">
            <div className="w-full max-w-sm">
              <Select
                label={t("dataset")}
                value={chosen}
                onChange={(e) => setChosen(e.target.value)}
              >
                <option value="">{t("choose")}</option>
                {datasets.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </Select>
            </div>
            <Button onClick={add} disabled={!dataset}>
              {t("addButton")}
            </Button>
          </div>
        )}
      </Part>

      {Object.keys(model.tables).length === 0 ? (
        <Part title={t("title")} intro={t("empty")}>
          {null}
        </Part>
      ) : (
        Object.entries(model.tables).map(([name, table]) => (
          <TableCard
            key={name}
            name={name}
            table={table}
            model={model}
            datasets={datasets}
            onChange={onChange}
          />
        ))
      )}
    </div>
  );
}

function TableCard({
  name,
  table,
  model,
  datasets,
  onChange,
}: PartProps & { name: string; table: DataModelTable }) {
  const t = useTranslations("models.data");
  const dataset = datasetOf(datasets, model, name);
  const columns = dataset?.columns ?? [];
  const dates = columns.filter(isDateColumn);
  const uses = usesOfTable(model, name);
  const usedBy = titlesOf(model, uses);
  const put = (next: DataModelTable) =>
    onChange({ ...model, tables: { ...model.tables, [name]: next } });

  const dateFor = (column: DatasetColumn) => ({
    column: column.name,
    // What was already said of that column holds here too.
    kind: dataModelDateKinds(model)(name, column.name) ?? ("local" as const),
    grain: "day",
  });

  const setKind = (kind: DataModelTable["kind"]) => {
    const { label, description, datasetId, params } = table;
    const common = { label, description, datasetId, params };
    if (kind === "rows") {
      put({ ...common, kind, ...(table.date ? { date: table.date } : {}) });
      return;
    }
    const first = table.date ?? (dates[0] ? dateFor(dates[0]) : undefined);
    const key = columns.find((one) => one.name !== first?.column);
    if (!first || !key) return;
    put({ ...common, kind, date: first, key: [key.name], gaps: "none" });
  };

  const setDate = (columnName: string) => {
    const column = columns.find((one) => one.name === columnName);
    if (table.kind === "snapshot") {
      if (column) put({ ...table, date: dateFor(column) });
      return;
    }
    const { date: _date, ...rest } = table;
    put(column ? { ...rest, date: dateFor(column) } : rest);
  };

  const setGrain = (grain: string) => {
    if (table.date) put({ ...table, date: { ...table.date, grain } });
  };

  const setKey = (column: string) => {
    if (table.kind === "snapshot") {
      if (column !== "") put({ ...table, key: [column] });
      return;
    }
    const { key: _key, ...rest } = table;
    put(column === "" ? rest : { ...rest, key: [column] });
  };

  const dateColumn = columns.find((one) => one.name === table.date?.column);
  const grains = GRANULARITIES.filter((one) => one !== "hour" || dateColumn?.type === "datetime");
  const key = table.key?.join(", ") ?? "";

  return (
    <Part
      title={titleOf(name, table)}
      intro={
        !dataset
          ? t("missing")
          : columns.length === 0
            ? t("noColumns", { name: dataset.name })
            : `${dataset.name} · ${t("columns", { count: columns.length })}`
      }
      actions={
        <Button
          variant="ghost"
          disabled={uses.length > 0}
          onClick={() => onChange(removeTable(model, name))}
        >
          {t("remove")}
        </Button>
      }
    >
      <div className="grid gap-3 border-t px-4 py-3 sm:grid-cols-2 lg:grid-cols-3">
        <TextField
          label={t("label")}
          value={table.label ?? ""}
          maxLength={DATASET_COLUMN_LABEL_MAX_LENGTH}
          onChange={(e) => {
            const { label: _label, ...rest } = table;
            put(e.target.value === "" ? rest : { ...rest, label: e.target.value });
          }}
        />
        <Select
          label={t("kind")}
          hint={table.kind === "rows" ? t("kindRowsHint") : t("kindSnapshotHint")}
          value={table.kind}
          onChange={(e) => setKind(e.target.value === "snapshot" ? "snapshot" : "rows")}
        >
          <option value="rows">{t("kindRows")}</option>
          <option
            value="snapshot"
            // A snapshot carries no other dates: turning it into snapshots would erase them.
            disabled={dates.length === 0 || (table.kind === "rows" && !!table.otherDates)}
          >
            {t("kindSnapshot")}
          </option>
        </Select>
        <Select
          label={t("date")}
          value={table.date?.column ?? ""}
          onChange={(e) => setDate(e.target.value)}
        >
          {table.kind === "rows" ? <option value="">{t("noDate")}</option> : null}
          {dates.map((one) => (
            <option key={one.name} value={one.name}>
              {columnName(one)}
            </option>
          ))}
        </Select>
        {table.date && dateColumn?.type === "datetime" ? (
          <Select
            label={t("dateKind")}
            value={table.date.kind}
            onChange={(e) => {
              if (!table.date) return;
              const kind = e.target.value === "instant" ? "instant" : "local";
              onChange(withDateKind(model, table.datasetId, table.date.column, kind));
            }}
          >
            <option value="local">{t("local")}</option>
            <option value="instant">{t("instant")}</option>
          </Select>
        ) : null}
        {table.date ? (
          <Select
            label={t("grain")}
            value={table.date.grain}
            onChange={(e) => setGrain(e.target.value)}
          >
            {grains.map((one) => (
              <option key={one} value={one}>
                {t(one)}
              </option>
            ))}
            {(grains as readonly string[]).includes(table.date.grain) ? null : (
              <option value={table.date.grain}>{table.date.grain}</option>
            )}
          </Select>
        ) : null}
        <Select label={t("key")} value={key} onChange={(e) => setKey(e.target.value)}>
          {table.kind === "rows" ? <option value="">{t("noKey")}</option> : null}
          {columns
            .filter((one) => table.kind === "rows" || one.name !== table.date.column)
            .map((one) => (
              <option key={one.name} value={one.name}>
                {columnName(one)}
              </option>
            ))}
          {(table.key?.length ?? 0) > 1 ? <option value={key}>{key}</option> : null}
        </Select>
        {table.kind === "snapshot" ? (
          <Select
            label={t("gaps")}
            value={table.gaps}
            onChange={(e) => put({ ...table, gaps: e.target.value === "carry" ? "carry" : "none" })}
          >
            <option value="none">{t("gapsNone")}</option>
            <option value="carry">{t("gapsCarry")}</option>
          </Select>
        ) : null}
      </div>
      {uses.length > 0 ? (
        <p className="border-t px-4 py-2 text-caption text-muted-foreground">
          {t("inUse", { uses: usedBy })}
        </p>
      ) : null}
    </Part>
  );
}

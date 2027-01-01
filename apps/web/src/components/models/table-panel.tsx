"use client";

import { DATASET_COLUMN_LABEL_MAX_LENGTH, type DatasetColumn, GRANULARITIES } from "@mixto/core";
import { type DataModelTable, dataModelDateKinds } from "@mixto/core/data-model";
import { Select, TextField } from "@mixto/ui";
import { useTranslations } from "next-intl";
import { isDateColumn, withDateKind } from "@/lib/model-editor/document";
import { usesLeftBy } from "@/lib/model-map/changes";
import { columnName, datasetOf, type PartProps, titlesOf } from "./shared";

/** What a table is in the model: what each row is, what its date is and what it is called. */
export function TablePanel({
  name,
  table,
  model,
  datasets,
  onChange,
  onRemove,
}: PartProps & { name: string; table: DataModelTable; onRemove: () => void }) {
  const t = useTranslations("models.data");
  const dataset = datasetOf(datasets, model, name);
  const columns = dataset?.columns ?? [];
  const dates = columns.filter(isDateColumn);
  const uses = usesLeftBy(model, name);
  const usedBy = titlesOf(model, uses, datasets);
  const put = (next: DataModelTable, about?: string) =>
    onChange({ ...model, tables: { ...model.tables, [name]: next } }, about);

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
    <div className="flex flex-col gap-3 p-4">
      {dataset === undefined ? (
        <p className="text-caption text-danger">{t("missing")}</p>
      ) : columns.length === 0 ? (
        <p className="text-caption text-danger">{t("noColumns", { name: dataset.name })}</p>
      ) : null}
      <TextField
        label={t("label")}
        value={table.label ?? ""}
        maxLength={DATASET_COLUMN_LABEL_MAX_LENGTH}
        onChange={(e) => {
          const { label: _label, ...rest } = table;
          put(e.target.value === "" ? rest : { ...rest, label: e.target.value }, `table ${name}`);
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
      {uses.length > 0 ? (
        <p className="text-caption text-muted-foreground">{t("inUse", { uses: usedBy })}</p>
      ) : (
        <button
          type="button"
          className="self-start text-support text-danger underline-offset-4 hover:underline"
          onClick={onRemove}
        >
          {t("removeThis")}
        </button>
      )}
    </div>
  );
}

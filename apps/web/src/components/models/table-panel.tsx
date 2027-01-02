"use client";

import { DATASET_COLUMN_LABEL_MAX_LENGTH, type DatasetColumn, GRANULARITIES } from "@mixto/core";
import {
  DATA_MODEL_MAX_KEY_COLUMNS,
  type DataModelTable,
  dataModelDateKinds,
} from "@mixto/core/data-model";
import { iconButtonClass, Select, TextField } from "@mixto/ui";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { asSnapshots, isDateColumn, withDateKind, withKey } from "@/lib/model-editor/document";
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
  /** It was said that it holds snapshots, and not yet what tells its rows apart. */
  const [asking, setAsking] = useState(false);
  const put = (next: DataModelTable, about?: string) =>
    onChange({ ...model, tables: { ...model.tables, [name]: next } }, about);

  const dateFor = (column: DatasetColumn) => ({
    column: column.name,
    // What was already said of that column holds here too.
    kind: dataModelDateKinds(model)(name, column.name) ?? ("local" as const),
    grain: "day",
  });

  const first = table.date ?? (dates[0] ? dateFor(dates[0]) : undefined);
  const setKind = (kind: DataModelTable["kind"]) => {
    if (kind === table.kind) return setAsking(false);
    if (kind === "rows") {
      const { label, description, datasetId, params } = table;
      const date = table.date ? { date: table.date } : {};
      put({ label, description, datasetId, params, kind, ...date });
      return;
    }
    const next = asSnapshots(table, first, table.key ?? []);
    // What tells its rows apart is asked before it is one: no column is taken for granted.
    if (next === null) setAsking(true);
    else put(next);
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

  const setKey = (next: readonly string[]) => {
    const made = asking ? asSnapshots(table, first, next) : withKey(table, next);
    if (made === null) return;
    put(made);
    setAsking(false);
  };

  const dateColumn = columns.find((one) => one.name === table.date?.column);
  const grains = GRANULARITIES.filter((one) => one !== "hour" || dateColumn?.type === "datetime");
  const isSnapshot = asking || table.kind === "snapshot";
  const key = asking ? [] : (table.key ?? []);
  const nameOf = (column: string) => {
    const found = columns.find((one) => one.name === column);
    return found ? columnName(found) : column;
  };
  const free = columns.filter(
    ({ name: one }) => !key.includes(one) && !(isSnapshot && one === (table.date ?? first)?.column),
  );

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
        hint={isSnapshot ? t("kindSnapshotHint") : t("kindRowsHint")}
        value={isSnapshot ? "snapshot" : "rows"}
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
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-support">{t("key")}</legend>
        {key.length === 0 && !asking ? (
          <p className="text-caption text-muted-foreground">{t("noKey")}</p>
        ) : null}
        {key.map((column) => (
          <div key={column} className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate">{nameOf(column)}</span>
            <button
              type="button"
              className={iconButtonClass("ghost", "small")}
              aria-label={t("removeKey", { name: nameOf(column) })}
              // Snapshots cannot do without: another one is added first.
              disabled={isSnapshot && key.length === 1}
              onClick={() => setKey(key.filter((one) => one !== column))}
            >
              <X aria-hidden className="size-4" />
            </button>
          </div>
        ))}
        {free.length === 0 || key.length >= DATA_MODEL_MAX_KEY_COLUMNS ? null : (
          <Select
            label={key.length === 0 ? t("chooseKey") : t("addKey")}
            hint={isSnapshot ? t("keySnapshotHint") : t("keyHint")}
            value=""
            onChange={(e) => setKey([...key, e.target.value])}
          >
            <option value="" />
            {free.map((one) => (
              <option key={one.name} value={one.name}>
                {columnName(one)}
              </option>
            ))}
          </Select>
        )}
      </fieldset>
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

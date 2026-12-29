"use client";

import { DATASET_COLUMN_LABEL_MAX_LENGTH } from "@mixto/core";
import {
  type DataModelDateKind,
  type DataModelDimension,
  dataModelDateKinds,
} from "@mixto/core/data-model";
import { Button, Select, TextField } from "@mixto/ui";
import { Split } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import {
  askedNames,
  isDateColumn,
  nameFor,
  removeDimension,
  usesOfDimension,
} from "@/lib/model-editor/document";
import {
  columnName,
  columnTitle,
  datasetOf,
  Empty,
  ListTable,
  Part,
  type PartProps,
  titleOf,
  titlesOf,
} from "./shared";

/** «Cortes»: the columns a metric is separated or filtered by. */
export function CutsPanel({ model, datasets, onChange }: PartProps) {
  const t = useTranslations("models.cuts");
  const data = useTranslations("models.data");
  const [table, setTable] = useState("");
  const [column, setColumn] = useState("");
  const [label, setLabel] = useState("");
  const [kind, setKind] = useState<DataModelDateKind>("local");
  const tables = Object.keys(model.tables);
  const columns = datasetOf(datasets, model, table)?.columns ?? [];
  const chosen = columns.find((one) => one.name === column);
  // What was already said of that column (in Datos or in another cut) holds here too.
  const declared = chosen ? dataModelDateKinds(model)(table, chosen.name) : undefined;
  const asksKind = chosen?.type === "datetime" && declared === undefined;

  const add = () => {
    if (!chosen) return;
    const title = label.trim() === "" ? columnName(chosen) : label.trim();
    const name = nameFor(title, askedNames(model));
    const dimension: DataModelDimension = {
      label: title.slice(0, DATASET_COLUMN_LABEL_MAX_LENGTH),
      table,
      column,
      ...(isDateColumn(chosen) ? { date: declared ?? (asksKind ? kind : "local") } : {}),
    };
    onChange({ ...model, dimensions: { ...model.dimensions, [name]: dimension } });
    setColumn("");
    setLabel("");
  };

  return (
    <div className="flex flex-col gap-4">
      <Part title={t("title")} intro={t("intro")}>
        {Object.keys(model.dimensions).length === 0 ? (
          <Empty>{tables.length === 0 ? t("needTables") : t("empty")}</Empty>
        ) : (
          <ListTable
            label={t("title")}
            icon={Split}
            columns={[t("label"), t("source")]}
            blockedKey="cuts"
            rows={Object.entries(model.dimensions).map(([name, dimension]) => ({
              key: name,
              name: titleOf(name, dimension),
              cells: [
                t("line", {
                  table: titleOf(dimension.table, model.tables[dimension.table]),
                  column: columnTitle(
                    datasetOf(datasets, model, dimension.table),
                    dimension.column,
                  ),
                }),
              ],
              blockedBy: titlesOf(model, usesOfDimension(model, name)),
              onRemove: () => onChange(removeDimension(model, name)),
            }))}
          />
        )}
      </Part>

      {tables.length === 0 ? null : (
        <Part title={t("add")} intro={t("addIntro")}>
          <div className="grid gap-3 border-t px-4 py-3 sm:grid-cols-3">
            <Select
              label={t("table")}
              value={table}
              onChange={(e) => {
                setTable(e.target.value);
                setColumn("");
              }}
            >
              <option value="" />
              {tables.map((name) => (
                <option key={name} value={name}>
                  {titleOf(name, model.tables[name])}
                </option>
              ))}
            </Select>
            <Select label={t("column")} value={column} onChange={(e) => setColumn(e.target.value)}>
              <option value="" />
              {columns.map((one) => (
                <option key={one.name} value={one.name}>
                  {columnName(one)}
                </option>
              ))}
            </Select>
            <TextField
              label={t("label")}
              value={label}
              placeholder={chosen ? columnName(chosen) : ""}
              maxLength={DATASET_COLUMN_LABEL_MAX_LENGTH}
              onChange={(e) => setLabel(e.target.value)}
            />
            {asksKind ? (
              <Select
                label={data("dateKind")}
                value={kind}
                onChange={(e) => setKind(e.target.value === "instant" ? "instant" : "local")}
              >
                <option value="local">{data("local")}</option>
                <option value="instant">{data("instant")}</option>
              </Select>
            ) : null}
          </div>
          <div className="border-t px-4 py-3">
            <Button disabled={!chosen} onClick={add}>
              {t("addButton")}
            </Button>
          </div>
        </Part>
      )}
    </div>
  );
}

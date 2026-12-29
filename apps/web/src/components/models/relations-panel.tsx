"use client";

import type { DataModel, DataModelRelation } from "@mixto/core/data-model";
import { Button, Select } from "@mixto/ui";
import { Link2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { nameFor, removeRelation, suggestRelations } from "@/lib/model-editor/document";
import {
  columnName,
  columnTitle,
  datasetOf,
  Empty,
  ListTable,
  Part,
  type PartProps,
  titleOf,
} from "./shared";

/** The relations and the other dates of a table are asked by name: they share names. */
function relationNames(model: DataModel): Set<string> {
  return new Set([
    ...Object.keys(model.relations),
    ...Object.values(model.tables).flatMap((table) =>
      table.kind === "rows" ? Object.keys(table.otherDates ?? {}) : [],
    ),
  ]);
}

/**
 * «Uniones»: how the tables are joined. The suggested ones only get in if the person chooses them.
 */
export function RelationsPanel({ model, datasets, onChange }: PartProps) {
  const t = useTranslations("models.relations");
  const [form, setForm] = useState({
    from: "",
    fromColumn: "",
    to: "",
    toColumn: "",
    cardinality: "many_to_one" as DataModelRelation["cardinality"],
  });
  const tables = Object.entries(model.tables);
  const columnsOf = (table: string) => datasetOf(datasets, model, table)?.columns ?? [];
  const tableTitle = (name: string) => titleOf(name, model.tables[name]);
  const suggestions = suggestRelations(model, columnsOf);

  const add = (relation: DataModelRelation) => {
    const name = nameFor(`${relation.from}_${relation.to}`, relationNames(model));
    onChange({ ...model, relations: { ...model.relations, [name]: relation } });
  };

  const complete =
    form.from !== "" &&
    form.to !== "" &&
    form.from !== form.to &&
    form.fromColumn !== "" &&
    form.toColumn !== "";

  const picker = (side: "from" | "to") => {
    const table = form[side];
    const columnField = side === "from" ? "fromColumn" : "toColumn";
    return (
      <>
        <Select
          label={t(side)}
          value={table}
          onChange={(e) => setForm({ ...form, [side]: e.target.value, [columnField]: "" })}
        >
          <option value="" />
          {tables.map(([name]) => (
            <option key={name} value={name}>
              {tableTitle(name)}
            </option>
          ))}
        </Select>
        <Select
          label={t(columnField)}
          value={form[columnField]}
          onChange={(e) => setForm({ ...form, [columnField]: e.target.value })}
        >
          <option value="" />
          {columnsOf(table).map((column) => (
            <option key={column.name} value={column.name}>
              {columnName(column)}
            </option>
          ))}
        </Select>
      </>
    );
  };

  if (tables.length < 2) {
    return (
      <Part title={t("title")} intro={t("intro")}>
        <Empty>{t("needTwo")}</Empty>
      </Part>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {suggestions.length > 0 ? (
        <Part title={t("suggestions")} intro={t("suggestionsHint")}>
          <ul>
            {suggestions.map((one) => (
              <li
                key={`${one.from}-${one.to}-${one.column}`}
                className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-2.5"
              >
                <span>
                  {t("suggestion", {
                    from: tableTitle(one.from),
                    to: tableTitle(one.to),
                    column: columnTitle(datasetOf(datasets, model, one.from), one.column),
                  })}
                </span>
                <Button
                  variant="secondary"
                  onClick={() =>
                    add({
                      from: one.from,
                      to: one.to,
                      on: [{ from: one.column, to: one.column }],
                      cardinality: "many_to_one",
                      default: false,
                    })
                  }
                >
                  {t("use")}
                </Button>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}

      <Part title={t("title")} intro={t("intro")}>
        {Object.keys(model.relations).length === 0 ? (
          <Empty>{t("empty")}</Empty>
        ) : (
          <ListTable
            label={t("title")}
            icon={Link2}
            columns={[t("join"), t("byColumn"), t("cardinality")]}
            rows={Object.entries(model.relations).map(([name, relation]) => ({
              key: name,
              name: t("joined", {
                from: tableTitle(relation.from),
                to: tableTitle(relation.to),
              }),
              cells: [
                relation.on
                  .map((pair) =>
                    t("pair", {
                      from: columnTitle(datasetOf(datasets, model, relation.from), pair.from),
                      to: columnTitle(datasetOf(datasets, model, relation.to), pair.to),
                    }),
                  )
                  .join(", "),
                relation.cardinality === "one_to_one" ? t("oneToOne") : t("manyToOne"),
              ],
              onRemove: () => onChange(removeRelation(model, name)),
            }))}
          />
        )}
      </Part>

      <Part title={t("add")} intro={t("addIntro")}>
        <div className="grid gap-3 border-t px-4 py-3 sm:grid-cols-2 lg:grid-cols-5">
          {picker("from")}
          {picker("to")}
          <Select
            label={t("cardinality")}
            value={form.cardinality}
            onChange={(e) =>
              setForm({
                ...form,
                cardinality: e.target.value === "one_to_one" ? "one_to_one" : "many_to_one",
              })
            }
          >
            <option value="many_to_one">{t("manyToOne")}</option>
            <option value="one_to_one">{t("oneToOne")}</option>
          </Select>
        </div>
        <div className="border-t px-4 py-3">
          <Button
            disabled={!complete}
            onClick={() => {
              add({
                from: form.from,
                to: form.to,
                on: [{ from: form.fromColumn, to: form.toColumn }],
                cardinality: form.cardinality,
                default: false,
              });
              setForm({ ...form, from: "", fromColumn: "", to: "", toColumn: "" });
            }}
          >
            {t("addButton")}
          </Button>
        </div>
      </Part>
    </div>
  );
}

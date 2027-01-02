"use client";

import { DATASET_COLUMN_LABEL_MAX_LENGTH, DATASET_COLUMN_MAX_DECIMALS } from "@mixto/core";
import {
  DATA_MODEL_UNIT_MAX_LENGTH,
  type DataModel,
  type DataModelMeasure,
} from "@mixto/core/data-model";
import { Select, TextArea, TextField } from "@mixto/ui";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { buttonPrimary, buttonSecondary } from "@/components/forms/classes";
import { FormulaEditor } from "@/components/formula-editor/formula-editor";
import type { FormulaName, FormulaTextProblem } from "@/lib/formula-editor/assist";
import { modelFormulaCheck } from "@/lib/formula-editor/model-check";
import {
  askedNames,
  isDateColumn,
  isNumberColumn,
  nameFor,
  usesOfMeasure,
} from "@/lib/model-editor/document";
import {
  AGGREGATIONS,
  type Aggregation,
  buildMeasure,
  columnKey,
  type FormatKind,
  formulaTakesCurrency,
  type MeasureForm,
  type MoneyFrom,
  needsOverTime,
  OVER_TIME,
  type OverTime,
  openedMeasureForm,
  SEVERAL_SETS,
  withColumnMoney,
} from "@/lib/model-editor/measure-form";
import {
  columnName,
  datasetOf,
  inOrder,
  type PartProps,
  tableTitle,
  titleOf,
  titlesOf,
} from "./shared";
import type { MeasureTrial } from "./use-model-draft";

const MODEL_NAMING = { kind: "model" } as const;

/** A measure: what it is called, how it is calculated and how it is seen. */
export function MeasurePanel({
  name,
  initial,
  model,
  datasets,
  currency,
  onTry,
  onClose,
  onSave,
  onRemove,
}: {
  /** `null`: it is a new one. */
  name: string | null;
  initial: MeasureForm;
  /** The model without what is being written here. */
  model: DataModel;
  datasets: PartProps["datasets"];
  currency: string | undefined;
  /** What is written can already be calculated; `null`, not yet. */
  onTry: (trial: MeasureTrial | null) => void;
  onClose: () => void;
  onSave: (name: string, measure: DataModelMeasure) => void;
  onRemove: (name: string) => void;
}) {
  const t = useTranslations("models.measures");
  const reasons = useTranslations("models.problem");
  const locale = useLocale();
  const columnOf = (of: MeasureForm) =>
    datasetOf(datasets, model, of.table)?.columns.find((one) => one.name === of.column);
  const [form, setForm] = useState(() => openedMeasureForm(initial, columnOf(initial)));
  const before = name === null ? undefined : model.measures[name];
  const set = (part: Partial<MeasureForm>) => {
    const chosen = "moneyFrom" in part || "moneyCode" in part || "moneyColumn" in part;
    const next = { ...form, ...part, ...(chosen ? { moneyByHand: true } : {}) };
    setForm(withColumnMoney(next, columnOf(next), currency));
  };

  const tables = inOrder(
    Object.entries(model.tables),
    ([table]) => tableTitle(datasets, model, table),
    locale,
  );
  const sets = inOrder(
    Object.entries(model.sets ?? {}),
    ([one, declared]) => titleOf(one, declared),
    locale,
  );
  const columns = datasetOf(datasets, model, form.table)?.columns ?? [];
  const usable =
    form.agg === "sum" || form.agg === "avg" ? columns.filter(isNumberColumn) : columns;
  // A column of another table (already saved) is not in the table list: it is shown all the same.
  const elsewhere = form.column !== "" && !usable.some((one) => one.name === form.column);
  const savedName = name ?? nameFor(form.label, askedNames(model));
  // Whether a summary of a column is said by its table; a formula, by what it reads.
  const overSnapshots =
    form.mode === "simple"
      ? model.tables[form.table]?.kind === "snapshot"
      : usesSnapshot(model, savedName, form, before);

  const readColumn = (table: string, column: string) =>
    datasetOf(datasets, model, table)?.columns.find((one) => one.name === column);

  const build = buildMeasure(form, before, overSnapshots, readColumn);

  // What is written is seen calculated on the map; on leaving, what is kept is seen again.
  const trial = build.ok ? JSON.stringify([savedName, build.measure]) : null;
  useEffect(() => {
    if (trial === null) return onTry(null);
    const [tried, measure] = JSON.parse(trial) as [string, DataModelMeasure];
    onTry({ name: tried, measure });
  }, [trial, onTry]);
  useEffect(() => () => onTry(null), [onTry]);
  const uses = name === null ? "" : titlesOf(model, usesOfMeasure(model, name), datasets);

  const save = () => {
    // What is not understood is already marked by the editor, in its place.
    if (!build.ok) return;
    onSave(savedName, build.measure);
  };

  /** What can be put in a formula, written as it names it. */
  const references: FormulaName[] = [
    ...inOrder(
      Object.entries(model.measures).filter(([other]) => other !== name),
      ([other, measure]) => titleOf(other, measure),
      locale,
    ).map(([other, measure]) => ({
      insert: `[${other.replaceAll("]", "]]")}]`,
      label: titleOf(other, measure),
      kind: "measure" as const,
    })),
    ...tables.map(([table]) => ({
      insert: `COUNTROWS([${table.replaceAll("]", "]]")}])`,
      label: t("countRowsOf", { table: tableTitle(datasets, model, table) }),
      kind: "table" as const,
    })),
    ...tables.flatMap(([table]) =>
      (datasetOf(datasets, model, table)?.columns ?? []).map((column) => ({
        insert: `[${table.replaceAll("]", "]]")}].[${column.name.replaceAll("]", "]]")}]`,
        label: `${tableTitle(datasets, model, table)} · ${columnName(column)}`,
        kind: "column" as const,
      })),
    ),
  ];
  const check = useMemo(
    () =>
      modelFormulaCheck(
        model,
        savedName,
        build.ok ? build.measure : undefined,
        datasets,
        currency ?? null,
      ),
    [model, savedName, build, datasets, currency],
  );
  const problemText = ({ reason, params }: FormulaTextProblem) => {
    const text = reasons.has(reason as "invalid")
      ? reasons(reason as "invalid")
      : reasons("invalid");
    const detail = params.column ?? params.name;
    return typeof detail === "string" ? `${text} (${detail})` : text;
  };

  const moneyColumns = tables.flatMap(([table]) =>
    (datasetOf(datasets, model, table)?.columns ?? [])
      .filter((column) => column.type === "text" && !isDateColumn(column))
      .map((column) => ({
        value: columnKey(table, column.name),
        label: `${tableTitle(datasets, model, table)} · ${columnName(column)}`,
      })),
  );

  return (
    <form
      className="flex min-h-full flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <div className="flex flex-1 flex-col gap-3 p-4">
        <TextField
          label={t("label")}
          value={form.label}
          maxLength={DATASET_COLUMN_LABEL_MAX_LENGTH}
          onChange={(e) => set({ label: e.target.value })}
        />
        <TextArea
          label={t("description")}
          rows={2}
          value={form.description}
          maxLength={1000}
          onChange={(e) => set({ description: e.target.value })}
        />
        <Select
          label={t("how")}
          value={form.mode}
          onChange={(e) => set({ mode: e.target.value === "formula" ? "formula" : "simple" })}
        >
          <option value="simple">{t("simple")}</option>
          <option value="formula">{t("formula")}</option>
        </Select>

        {form.mode === "simple" ? (
          <>
            <Select
              label={t("table")}
              value={form.table}
              onChange={(e) => set({ table: e.target.value, column: "" })}
            >
              {tables.map(([table]) => (
                <option key={table} value={table}>
                  {tableTitle(datasets, model, table)}
                </option>
              ))}
            </Select>
            <Select
              label={t("operation")}
              value={form.agg}
              onChange={(e) => set({ agg: e.target.value as Aggregation })}
            >
              {AGGREGATIONS.map((agg) => (
                <option key={agg} value={agg}>
                  {t(agg)}
                </option>
              ))}
            </Select>
            {form.agg === "count_rows" ? null : (
              <Select
                label={t("column")}
                value={form.column}
                onChange={(e) => set({ column: e.target.value })}
              >
                <option value="" />
                {usable.map((column) => (
                  <option key={column.name} value={column.name}>
                    {columnName(column)}
                  </option>
                ))}
                {elsewhere ? <option value={form.column}>{form.column}</option> : null}
              </Select>
            )}
          </>
        ) : (
          <FormulaEditor
            label={t("formulaLabel")}
            hint={t("formulaHint")}
            value={form.formula}
            onChange={(formula) => set({ formula })}
            names={references}
            naming={MODEL_NAMING}
            check={check}
            problemText={problemText}
          />
        )}

        {overSnapshots ? (
          <Select
            label={t("overTime")}
            hint={t("overTimeHint")}
            value={form.overTime}
            onChange={(e) => set({ overTime: e.target.value as OverTime })}
          >
            {OVER_TIME.map((one) => (
              <option key={one} value={one}>
                {t(one)}
              </option>
            ))}
          </Select>
        ) : null}

        {sets.length === 0 && form.within === "" ? null : (
          <Select
            label={t("within")}
            hint={t("withinHint")}
            value={form.within}
            onChange={(e) => set({ within: e.target.value })}
          >
            <option value="">{t("withinAll")}</option>
            {form.within === SEVERAL_SETS ? (
              <option value={SEVERAL_SETS}>
                {(before?.sets ?? []).map((one) => titleOf(one, model.sets?.[one])).join(", ")}
              </option>
            ) : null}
            {sets.map(([one, declared]) => (
              <option key={one} value={one}>
                {titleOf(one, declared)}
              </option>
            ))}
          </Select>
        )}

        <Select
          label={t("format")}
          value={form.format}
          onChange={(e) => set({ format: e.target.value as FormatKind })}
        >
          <option value="auto">{t("auto")}</option>
          <option value="number">{t("number")}</option>
          <option value="percent">{t("percent")}</option>
          <option value="currency">{t("currency")}</option>
        </Select>
        {form.format === "auto" ? null : (
          <Select
            label={t("decimals")}
            value={form.decimals}
            onChange={(e) => set({ decimals: e.target.value })}
          >
            <option value="">{t("decimalsAuto")}</option>
            {Array.from({ length: DATASET_COLUMN_MAX_DECIMALS + 1 }, (_, at) => String(at)).map(
              (one) => (
                <option key={one} value={one}>
                  {one}
                </option>
              ),
            )}
          </Select>
        )}
        {form.format === "number" ? (
          <TextField
            label={t("unit")}
            value={form.unit}
            maxLength={DATA_MODEL_UNIT_MAX_LENGTH}
            onChange={(e) => set({ unit: e.target.value })}
          />
        ) : null}
        {form.format === "currency" &&
        (form.mode === "simple" || formulaTakesCurrency(form.formula, readColumn)) ? (
          <>
            <Select
              label={t("moneyFrom")}
              value={form.moneyFrom}
              onChange={(e) => set({ moneyFrom: e.target.value as MoneyFrom })}
            >
              <option value="workspace">{t("moneyWorkspace")}</option>
              <option value="fixed">{t("moneyFixed")}</option>
              <option value="column">{t("moneyColumn")}</option>
            </Select>
            {form.moneyFrom === "fixed" ? (
              <TextField
                label={t("moneyCode")}
                value={form.moneyCode}
                maxLength={3}
                onChange={(e) => set({ moneyCode: e.target.value.toUpperCase() })}
              />
            ) : null}
            {form.moneyFrom === "column" ? (
              <Select
                label={t("column")}
                value={form.moneyColumn}
                onChange={(e) => set({ moneyColumn: e.target.value })}
              >
                <option value="" />
                {moneyColumns.map((one) => (
                  <option key={one.value} value={one.value}>
                    {one.label}
                  </option>
                ))}
              </Select>
            ) : null}
          </>
        ) : null}
        {name === null ? null : uses === "" ? (
          <button
            type="button"
            className="self-start text-support text-danger underline-offset-4 hover:underline"
            onClick={() => onRemove(name)}
          >
            {t("removeThis")}
          </button>
        ) : (
          <p className="text-caption text-muted-foreground">{t("inUse", { uses })}</p>
        )}
      </div>
      <div className="sticky bottom-0 flex flex-wrap gap-2 border-t bg-background px-4 py-3">
        <button type="submit" disabled={!build.ok} className={`flex-1 ${buttonPrimary}`}>
          {t(name === null ? "addThis" : "done")}
        </button>
        <button type="button" className={buttonSecondary} onClick={onClose}>
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}

function usesSnapshot(
  model: DataModel,
  name: string,
  form: MeasureForm,
  before: DataModelMeasure | undefined,
): boolean {
  const bare = buildMeasure(form, before, false);
  return bare.ok && needsOverTime(model, name, bare.measure);
}

"use client";

import { DATASET_COLUMN_LABEL_MAX_LENGTH, DATASET_COLUMN_MAX_DECIMALS } from "@mixto/core";
import {
  DATA_MODEL_UNIT_MAX_LENGTH,
  type DataModel,
  type DataModelMeasure,
  isFormulaMeasure,
} from "@mixto/core/data-model";
import { printFormula } from "@mixto/core/formula";
import { Button, Dialog, Select, TextArea, TextField } from "@mixto/ui";
import { Sigma } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { FormulaEditor } from "@/components/formula-editor/formula-editor";
import type { FormulaName, FormulaTextProblem } from "@/lib/formula-editor/assist";
import { modelFormulaCheck } from "@/lib/formula-editor/model-check";
import {
  askedNames,
  isDateColumn,
  isNumberColumn,
  nameFor,
  removeMeasure,
  usesOfMeasure,
} from "@/lib/model-editor/document";
import {
  AGGREGATIONS,
  type Aggregation,
  buildMeasure,
  columnKey,
  emptyMeasureForm,
  type FormatKind,
  formulaTakesCurrency,
  type MeasureForm,
  type MoneyFrom,
  measureForm,
  needsOverTime,
  OVER_TIME,
  type OverTime,
  openedMeasureForm,
  withColumnMoney,
} from "@/lib/model-editor/measure-form";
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

/** «Métricas»: the named numbers everyone calculates the same. */
export function MeasuresPanel({
  model,
  datasets,
  onChange,
  currency,
}: PartProps & { currency: string | undefined }) {
  const t = useTranslations("models.measures");
  const [editing, setEditing] = useState<{ name: string | null; form: MeasureForm } | null>(null);
  const tables = Object.keys(model.tables);

  const summary = (measure: DataModelMeasure): string => {
    if (isFormulaMeasure(measure)) return printFormula(measure.value.formula);
    const table = titleOf(measure.table, model.tables[measure.table]);
    if (measure.value.agg === "count_rows") return t("summaryRows", { table });
    const owner = "columnTable" in measure.value ? measure.value.columnTable : undefined;
    return t("summaryOf", {
      operation: t(measure.value.agg),
      table,
      column: columnTitle(datasetOf(datasets, model, owner ?? measure.table), measure.value.column),
    });
  };

  /** How the figure looks, with its currency if the metric fixes it. */
  const shownAs = (measure: DataModelMeasure): string => {
    const format = measure.format;
    if (format === undefined) return t("auto");
    // A formula carries its currency in the value; a summary, in the format.
    const money = isFormulaMeasure(measure)
      ? measure.value.currency
      : "currency" in format
        ? format.currency
        : undefined;
    // A formula keeps the currency of its amounts even if it is shown as something else.
    return format.kind === "currency" && money?.kind === "fixed"
      ? `${t(format.kind)} · ${money.currency}`
      : t(format.kind);
  };

  return (
    <>
      <Part
        title={t("title")}
        intro={t("intro")}
        actions={
          <Button
            disabled={tables.length === 0}
            onClick={() => setEditing({ name: null, form: emptyMeasureForm(model, currency) })}
          >
            {t("add")}
          </Button>
        }
      >
        {Object.keys(model.measures).length === 0 ? (
          <Empty>{tables.length === 0 ? t("needTables") : t("empty")}</Empty>
        ) : (
          <ListTable
            label={t("title")}
            icon={Sigma}
            columns={[t("label"), t("how"), t("format")]}
            blockedKey="measures"
            rows={Object.entries(model.measures).map(([name, measure]) => ({
              key: name,
              name: titleOf(name, measure),
              note: measure.description,
              cells: [summary(measure), shownAs(measure)],
              blockedBy: titlesOf(model, usesOfMeasure(model, name)),
              onRemove: () => onChange(removeMeasure(model, name)),
              actions: (
                <Button
                  variant="secondary"
                  onClick={() =>
                    setEditing({ name, form: measureForm(model, name, measure, currency) })
                  }
                >
                  {t("edit")}
                </Button>
              ),
            }))}
          />
        )}
      </Part>

      {editing ? (
        <MeasureDialog
          name={editing.name}
          initial={editing.form}
          model={model}
          datasets={datasets}
          currency={currency}
          onClose={() => setEditing(null)}
          onSave={(name, measure) => {
            onChange({ ...model, measures: { ...model.measures, [name]: measure } });
            setEditing(null);
          }}
        />
      ) : null}
    </>
  );
}

const MODEL_NAMING = { kind: "model" } as const;

function MeasureDialog({
  name,
  initial,
  model,
  datasets,
  currency,
  onClose,
  onSave,
}: {
  name: string | null;
  initial: MeasureForm;
  model: DataModel;
  datasets: PartProps["datasets"];
  currency: string | undefined;
  onClose: () => void;
  onSave: (name: string, measure: DataModelMeasure) => void;
}) {
  const t = useTranslations("models.measures");
  const reasons = useTranslations("models.problem");
  const columnOf = (of: MeasureForm) =>
    datasetOf(datasets, model, of.table)?.columns.find((one) => one.name === of.column);
  const [form, setForm] = useState(() => openedMeasureForm(initial, columnOf(initial)));
  const before = name === null ? undefined : model.measures[name];
  const set = (part: Partial<MeasureForm>) => {
    const chosen = "moneyFrom" in part || "moneyCode" in part || "moneyColumn" in part;
    const next = { ...form, ...part, ...(chosen ? { moneyByHand: true } : {}) };
    setForm(withColumnMoney(next, columnOf(next), currency));
  };

  const tables = Object.entries(model.tables);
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

  const save = () => {
    // What is not understood is already marked by the editor, in its place.
    if (!build.ok) return;
    onSave(savedName, build.measure);
  };

  /** What can be put in a formula, written as it names it. */
  const references: FormulaName[] = [
    ...Object.entries(model.measures)
      .filter(([other]) => other !== name)
      .map(([other, measure]) => ({
        insert: `[${other.replaceAll("]", "]]")}]`,
        label: titleOf(other, measure),
        kind: "measure" as const,
      })),
    ...tables.map(([table, piece]) => ({
      insert: `COUNTROWS([${table.replaceAll("]", "]]")}])`,
      label: t("countRowsOf", { table: titleOf(table, piece) }),
      kind: "table" as const,
    })),
    ...tables.flatMap(([table, piece]) =>
      (datasetOf(datasets, model, table)?.columns ?? []).map((column) => ({
        insert: `[${table.replaceAll("]", "]]")}].[${column.name.replaceAll("]", "]]")}]`,
        label: `${titleOf(table, piece)} · ${columnName(column)}`,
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

  const moneyColumns = tables.flatMap(([table, piece]) =>
    (datasetOf(datasets, model, table)?.columns ?? [])
      .filter((column) => column.type === "text" && !isDateColumn(column))
      .map((column) => ({
        value: columnKey(table, column.name),
        label: `${titleOf(table, piece)} · ${columnName(column)}`,
      })),
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={name === null ? t("newTitle") : t("editTitle")}
      closeLabel={t("close")}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button onClick={save} disabled={!build.ok}>
            {t("save")}
          </Button>
        </>
      }
    >
      {/* It scrolls inside so that the buttons below stay in view. It leaves on each side the room of the
          theme focus outline (its width plus its offset): without it, the scrolling edge cuts it. */}
      <div className="-m-[calc(var(--mx-border-focus-width)+var(--mx-border-focus-offset))] flex flex-col gap-3 overflow-y-auto p-[calc(var(--mx-border-focus-width)+var(--mx-border-focus-offset))]">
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
              {tables.map(([table, piece]) => (
                <option key={table} value={table}>
                  {titleOf(table, piece)}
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
      </div>
    </Dialog>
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

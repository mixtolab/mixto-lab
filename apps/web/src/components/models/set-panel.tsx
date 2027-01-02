"use client";

/** A set of the model (ADR 0430): whose values they are and what each of them has to have. */
import { DATASET_COLUMN_LABEL_MAX_LENGTH } from "@mixto/core";
import {
  DATA_MODEL_SET_MAX_DAYS,
  type DataModel,
  type DataModelSet,
  isPlainMeasure,
} from "@mixto/core/data-model";
import { Select, TextArea, TextField } from "@mixto/ui";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { buttonPrimary, buttonSecondary } from "@/components/forms/classes";
import { nameFor, usesOfSet } from "@/lib/model-editor/document";
import { inOrder, type PartProps, tableTitle, titleOf, titlesOf } from "./shared";

const MIN_DAYS = 2;

/** The days that were written; `null`, something that is not a number of days. */
function daysOf(text: string): number | undefined | null {
  const written = text.trim();
  if (written === "") return undefined;
  const days = /^\d+$/.test(written) ? Number(written) : 0;
  return days >= MIN_DAYS && days <= DATA_MODEL_SET_MAX_DAYS ? days : null;
}

/** The cuts a set can be of: who is in both periods is not asked of a date. */
export const cutsForSets = (model: DataModel) =>
  Object.entries(model.dimensions).filter(
    ([, { date, table }]) => date === undefined && table !== model.time?.calendar?.table,
  );

export function SetPanel({
  name,
  model,
  datasets,
  onClose,
  onSave,
  onRemove,
}: {
  /** `null`: it is a new one. */
  name: string | null;
  model: DataModel;
  datasets: PartProps["datasets"];
  onClose: () => void;
  onSave: (name: string, set: DataModelSet) => void;
  onRemove: (name: string) => void;
}) {
  const t = useTranslations("models.sets");
  const locale = useLocale();
  const before = name === null ? undefined : model.sets?.[name];
  const [label, setLabel] = useState(before?.label ?? name ?? "");
  const [description, setDescription] = useState(before?.description ?? "");
  const [dimension, setDimension] = useState(before?.dimension ?? "");
  const [has, setHas] = useState(before?.has ?? "");
  const [written, setWritten] = useState(String(before?.atLeastDays ?? ""));

  const cutTitle = (one: string) => titleOf(one, model.dimensions[one]);
  const placed = (one: string, table: string) =>
    `${tableTitle(datasets, model, table)} · ${cutTitle(one)}`;
  const cuts = inOrder(cutsForSets(model), ([one, { table }]) => placed(one, table), locale);
  const measures = inOrder(
    Object.entries(model.measures).filter(([one]) => isPlainMeasure(model, one)),
    ([one, measure]) => titleOf(one, measure),
    locale,
  );
  // What it already had is shown even if it is no longer of use: that is what has to be fixed.
  const lostCut = dimension !== "" && !cuts.some(([one]) => one === dimension);
  const lostMeasure = has !== "" && !measures.some(([one]) => one === has);
  const days = daysOf(written);
  const ready = label.trim() !== "" && dimension !== "" && has !== "" && days !== null;
  const uses = name === null ? "" : titlesOf(model, usesOfSet(model, name), datasets);

  if (cuts.length === 0 || measures.length === 0) {
    return <p className="p-4 text-muted-foreground">{t("needs")}</p>;
  }
  return (
    <form
      className="flex min-h-full flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        const about = description.trim();
        onSave(name ?? nameFor(label, new Set(Object.keys(model.sets ?? {}))), {
          label: label.trim(),
          ...(about === "" ? {} : { description: about }),
          dimension,
          has,
          ...(days === undefined ? {} : { atLeastDays: days }),
        });
      }}
    >
      <div className="flex flex-1 flex-col gap-3 p-4">
        <TextField
          label={t("label")}
          value={label}
          maxLength={DATASET_COLUMN_LABEL_MAX_LENGTH}
          onChange={(event) => setLabel(event.target.value)}
        />
        <TextArea
          label={t("description")}
          rows={2}
          value={description}
          maxLength={1000}
          onChange={(event) => setDescription(event.target.value)}
        />
        <Select
          label={t("dimension")}
          value={dimension}
          onChange={(event) => setDimension(event.target.value)}
        >
          <option value="" />
          {cuts.map(([one, { table }]) => (
            <option key={one} value={one}>
              {placed(one, table)}
            </option>
          ))}
          {lostCut ? <option value={dimension}>{cutTitle(dimension)}</option> : null}
        </Select>
        <Select label={t("has")} value={has} onChange={(event) => setHas(event.target.value)}>
          <option value="" />
          {measures.map(([one, measure]) => (
            <option key={one} value={one}>
              {titleOf(one, measure)}
            </option>
          ))}
          {lostMeasure ? <option value={has}>{titleOf(has, model.measures[has])}</option> : null}
        </Select>
        <TextField
          label={t("atLeastDays")}
          hint={t("atLeastDaysHint")}
          error={days === null ? t("badDays", { max: DATA_MODEL_SET_MAX_DAYS }) : undefined}
          inputMode="numeric"
          value={written}
          onChange={(event) => setWritten(event.target.value)}
        />
        {dimension === "" || has === "" ? null : (
          <p className="text-caption text-muted-foreground">
            {t("reads", {
              dimension: cutTitle(dimension),
              measure: titleOf(has, model.measures[has]),
            })}
          </p>
        )}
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
        <button type="submit" disabled={!ready} className={`flex-1 ${buttonPrimary}`}>
          {t(name === null ? "addThis" : "done")}
        </button>
        <button type="button" className={buttonSecondary} onClick={onClose}>
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}

"use client";

import { DATASET_DATE_UNITS, type DatasetColumn } from "@mixto/core";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonSecondary } from "@/components/state-panel";
import type { DateSuggestion } from "@/lib/dataset-api";

type Unit = DatasetColumn["dateUnit"];

export function withDateUnit(column: DatasetColumn, value: Unit): DatasetColumn {
  const { dateUnit: _old, ...rest } = column;
  return value ? { ...rest, dateUnit: value } : rest;
}

export function DateUnitChoice({
  column,
  value,
  onChange,
}: {
  column: string;
  value: Unit;
  onChange: (value: Unit) => void;
}) {
  const t = useTranslations("datasets.dateUnit");
  return (
    <label className="flex min-w-0 flex-col gap-1 text-body font-emphasis">
      <span className="break-all">{t("question", { column })}</span>
      <select
        className={inputClass}
        value={value ?? ""}
        onChange={(e) => onChange(DATASET_DATE_UNITS.find((unit) => unit === e.target.value))}
      >
        <option value="">{t("none")}</option>
        {DATASET_DATE_UNITS.map((unit) => (
          <option key={unit} value={unit}>
            {t(unit)}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A suggestion lives only in this control. Saving the draft cannot accept it. */
export function DateReview({
  suggestion: { column, result },
  onChoose,
}: {
  suggestion: DateSuggestion;
  onChoose: (value: Unit) => void;
}) {
  const t = useTranslations("datasets.dateUnit");
  const [choice, setChoice] = useState<Unit>(
    result === "day" || result === "week" ? result : undefined,
  );
  if (result === "ambiguous") return <p role="status">{t("reason.ambiguous", { column })}</p>;
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-theme border bg-surface p-3">
      <p role="status" className="text-body">
        {t(`reason.${result}`)}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <DateUnitChoice column={column} value={choice} onChange={setChoice} />
        <button
          type="button"
          className={buttonSecondary}
          disabled={!choice}
          aria-label={t("confirmFor", { column })}
          onClick={() => onChoose(choice)}
        >
          {t("confirm")}
        </button>
        <button
          type="button"
          className={buttonSecondary}
          aria-label={t("skipFor", { column })}
          onClick={() => onChoose(undefined)}
        >
          {t("skip")}
        </button>
      </div>
      <p className="text-caption text-muted-foreground">{t("impact")}</p>
    </div>
  );
}

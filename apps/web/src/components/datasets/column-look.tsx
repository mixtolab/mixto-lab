"use client";

import {
  DATASET_COLUMN_FORMATS,
  DATASET_COLUMN_MAX_DECIMALS,
  DATASET_COLUMN_UNIT_MAX_LENGTH,
  type DatasetColumn,
  formatFitsType,
  isNumberFormat,
} from "@mixto/core";
import { useTranslations } from "next-intl";
import { type ReactNode, useId } from "react";
import { inputClass } from "@/components/forms/field";
import { useCurrencyOptions } from "@/lib/use-currency-options";
import { DateUnitChoice, withDateUnit } from "./date-unit";

function Labeled({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-caption text-muted-foreground">
        {label}
      </label>
      {children}
    </div>
  );
}

const DECIMAL_CHOICES = Array.from({ length: DATASET_COLUMN_MAX_DECIMALS + 1 }, (_, i) => i);

/**
 * How the values of a column are seen wherever it is used (ADR 0038): its shape, its decimals, what
 * it is in and, in a date, what each row stands for. Each change is seen in the rows at once.
 */
export function ColumnLook({
  column,
  repeated,
  onChange,
}: {
  column: DatasetColumn;
  /** Another column has the same name: what a date stands for cannot be told apart. */
  repeated: boolean;
  onChange: (next: DatasetColumn) => void;
}) {
  const t = useTranslations("datasets.columns");
  const date = useTranslations("datasets.dateUnit");
  const table = useTranslations("datasets.table");
  const id = useId();
  const formats = DATASET_COLUMN_FORMATS.filter((one) => formatFitsType(one, column.type));
  const numeric = column.format !== null && isNumberFormat(column.format);
  const isDate = column.type === "date" || column.type === "datetime";
  if (formats.length === 0 && !isDate) {
    return <p className="w-60 text-support text-muted-foreground">{table("asIs")}</p>;
  }
  return (
    <div className="flex w-64 flex-col gap-3">
      {formats.length === 0 ? null : (
        <Labeled id={`${id}-format`} label={t("format")}>
          <select
            id={`${id}-format`}
            value={column.format ?? ""}
            className={inputClass}
            onChange={(event) => {
              const format = formats.find((one) => one === event.target.value) ?? null;
              onChange({
                ...column,
                format,
                decimals: format !== null && isNumberFormat(format) ? column.decimals : null,
                currency: format === "currency" ? column.currency : null,
                unit: format === "number" ? column.unit : null,
              });
            }}
          >
            <option value="">{t("formats.auto")}</option>
            {formats.map((one) => (
              <option key={one} value={one}>
                {t(`formats.${one}`)}
              </option>
            ))}
          </select>
        </Labeled>
      )}
      {numeric ? (
        <Labeled id={`${id}-decimals`} label={t("decimals")}>
          <select
            id={`${id}-decimals`}
            value={column.decimals === null ? "" : String(column.decimals)}
            className={inputClass}
            onChange={(event) =>
              onChange({
                ...column,
                decimals: DECIMAL_CHOICES.find((n) => String(n) === event.target.value) ?? null,
              })
            }
          >
            <option value="">{t("formats.auto")}</option>
            {DECIMAL_CHOICES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </Labeled>
      ) : null}
      {column.format === "currency" ? (
        <CurrencyChoice
          id={`${id}-currency`}
          value={column.currency}
          onChange={(currency) => onChange({ ...column, currency })}
        />
      ) : null}
      {column.format === "number" ? (
        <Labeled id={`${id}-unit`} label={t("unit")}>
          <input
            id={`${id}-unit`}
            value={column.unit ?? ""}
            maxLength={DATASET_COLUMN_UNIT_MAX_LENGTH}
            className={inputClass}
            onChange={({ target: { value } }) =>
              onChange({ ...column, unit: value.trim() === "" ? null : value })
            }
          />
        </Labeled>
      ) : null}
      {isDate ? (
        <div className="flex flex-col gap-1">
          {repeated && !column.dateUnit ? (
            <p className="text-support">{date("reason.ambiguous", { column: column.name })}</p>
          ) : (
            <DateUnitChoice
              column={column.name}
              value={column.dateUnit}
              onChange={(value) => onChange(withDateUnit(column, value))}
            />
          )}
          <p className="text-caption text-muted-foreground">{date("impact")}</p>
        </div>
      ) : null}
    </div>
  );
}

/** What currency an amount is in. Without choosing, that of the workspace. */
function CurrencyChoice({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string | null;
  onChange: (currency: string | null) => void;
}) {
  const t = useTranslations("datasets.columns");
  const currencies = useCurrencyOptions(value);
  return (
    <Labeled id={id} label={t("currency")}>
      <select
        id={id}
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value === "" ? null : event.target.value)}
        className={inputClass}
      >
        <option value="">{t("workspaceCurrency")}</option>
        {currencies.map((one) => (
          <option key={one.code} value={one.code}>
            {one.label}
          </option>
        ))}
      </select>
    </Labeled>
  );
}

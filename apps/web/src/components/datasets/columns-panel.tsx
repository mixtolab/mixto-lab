"use client";

import {
  DATASET_COLUMN_FORMATS,
  DATASET_COLUMN_LABEL_MAX_LENGTH,
  DATASET_COLUMN_MAX_DECIMALS,
  DATASET_COLUMN_ROLES,
  DATASET_COLUMN_UNIT_MAX_LENGTH,
  type DatasetColumn,
  formatFitsType,
  isNumberFormat,
} from "@mixto/core";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { inputClass } from "@/components/forms/field";
import { useCurrencyOptions } from "@/lib/use-currency-options";

import { DateUnitChoice, withDateUnit } from "./date-unit";

function Labeled({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-caption font-emphasis text-muted-foreground">
        {label}
      </label>
      {children}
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
        onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
        className={inputClass}
      >
        <option value="">{t("workspaceCurrency")}</option>
        {currencies.map((c) => (
          <option key={c.code} value={c.code}>
            {c.label}
          </option>
        ))}
      </select>
    </Labeled>
  );
}

const DECIMAL_CHOICES = Array.from({ length: DATASET_COLUMN_MAX_DECIMALS + 1 }, (_, i) => i);

/**
 * The columns of the last measured result, with the settings of each one: what it is called for
 * whoever looks, whether it is a dimension or a measure, and how its value is shown (ADR 0038). The
 * name and type are the source's and are not edited.
 */
export function ColumnsPanel({
  columns,
  onChange,
}: {
  columns: readonly DatasetColumn[];
  onChange: (columns: DatasetColumn[]) => void;
}) {
  const t = useTranslations("datasets.columns");
  const date = useTranslations("datasets.dateUnit");
  const tTypes = useTranslations("datasets.grid.types");

  if (columns.length === 0) {
    return <p className="text-body text-muted-foreground">{t("none")}</p>;
  }

  const replace = (index: number, next: DatasetColumn) =>
    onChange(columns.map((c, i) => (i === index ? next : c)));

  return (
    <div className="flex flex-col gap-3">
      <p className="text-body text-muted-foreground">{t("hint")}</p>
      <ul className="flex flex-col gap-3">
        {columns.map((c, index) => {
          const id = `column-${index}`;
          const formats = DATASET_COLUMN_FORMATS.filter((f) => formatFitsType(f, c.type));
          const numeric = c.format !== null && isNumberFormat(c.format);
          return (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: a column name may repeat
              key={index}
              className="flex flex-col gap-3 rounded-theme border bg-surface p-4 text-surface-foreground"
            >
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="min-w-0 break-all font-mono text-body font-emphasis">
                  {c.name}
                </span>
                <span className="text-caption text-muted-foreground">{tTypes(c.type)}</span>
              </div>
              {c.type === "date" || c.type === "datetime" ? (
                <div className="flex flex-col gap-1">
                  {columns.some((other, at) => at !== index && other.name === c.name) &&
                  !c.dateUnit ? (
                    <p>{date("reason.ambiguous", { column: c.name })}</p>
                  ) : (
                    <DateUnitChoice
                      column={c.name}
                      value={c.dateUnit}
                      onChange={(value) => replace(index, withDateUnit(c, value))}
                    />
                  )}
                  <p className="text-caption text-muted-foreground">{date("impact")}</p>
                </div>
              ) : null}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Labeled id={`${id}-label`} label={t("label")}>
                  <input
                    id={`${id}-label`}
                    value={c.label ?? ""}
                    maxLength={DATASET_COLUMN_LABEL_MAX_LENGTH}
                    onChange={(e) =>
                      replace(index, {
                        ...c,
                        label: e.target.value.trim() === "" ? null : e.target.value,
                      })
                    }
                    className={inputClass}
                  />
                </Labeled>
                <Labeled id={`${id}-role`} label={t("role")}>
                  <select
                    id={`${id}-role`}
                    value={c.role}
                    onChange={(e) =>
                      replace(index, {
                        ...c,
                        role: e.target.value === "measure" ? "measure" : "dimension",
                      })
                    }
                    className={inputClass}
                  >
                    {DATASET_COLUMN_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {t(`roles.${role}`)}
                      </option>
                    ))}
                  </select>
                </Labeled>
                <Labeled id={`${id}-format`} label={t("format")}>
                  <select
                    id={`${id}-format`}
                    value={c.format ?? ""}
                    disabled={formats.length === 0}
                    onChange={(e) => {
                      const format = formats.find((f) => f === e.target.value) ?? null;
                      replace(index, {
                        ...c,
                        format,
                        decimals: format !== null && isNumberFormat(format) ? c.decimals : null,
                        currency: format === "currency" ? c.currency : null,
                        unit: format === "number" ? c.unit : null,
                      });
                    }}
                    className={inputClass}
                  >
                    <option value="">{t("formats.auto")}</option>
                    {formats.map((f) => (
                      <option key={f} value={f}>
                        {t(`formats.${f}`)}
                      </option>
                    ))}
                  </select>
                </Labeled>
                <Labeled id={`${id}-decimals`} label={t("decimals")}>
                  <select
                    id={`${id}-decimals`}
                    value={c.decimals === null ? "" : String(c.decimals)}
                    disabled={!numeric}
                    onChange={(e) =>
                      replace(index, {
                        ...c,
                        decimals: DECIMAL_CHOICES.find((n) => String(n) === e.target.value) ?? null,
                      })
                    }
                    className={inputClass}
                  >
                    <option value="">{t("formats.auto")}</option>
                    {DECIMAL_CHOICES.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </Labeled>
                {c.format === "currency" ? (
                  <CurrencyChoice
                    id={`${id}-currency`}
                    value={c.currency}
                    onChange={(currency) => replace(index, { ...c, currency })}
                  />
                ) : null}
                {c.format === "number" ? (
                  <Labeled id={`${id}-unit`} label={t("unit")}>
                    <input
                      id={`${id}-unit`}
                      value={c.unit ?? ""}
                      maxLength={DATASET_COLUMN_UNIT_MAX_LENGTH}
                      onChange={(e) =>
                        replace(index, {
                          ...c,
                          unit: e.target.value.trim() === "" ? null : e.target.value,
                        })
                      }
                      className={inputClass}
                    />
                  </Labeled>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

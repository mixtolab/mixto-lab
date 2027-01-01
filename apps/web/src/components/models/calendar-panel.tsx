"use client";

import { DATASET_COLUMN_LABEL_MAX_LENGTH } from "@mixto/core";
import { calendarNames } from "@mixto/core/calendar";
import type { DataModel } from "@mixto/core/data-model";
import { Select, TextField } from "@mixto/ui";
import { useLocale, useTranslations } from "next-intl";
import { useMemo } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import { type ModelStart, withCommonDate } from "@/lib/model-map/changes";

/** With which zone and which week the dates of the tables are cut. */
export function CalendarPanel({
  model,
  start,
  onChange,
}: {
  model: DataModel;
  start: ModelStart;
  onChange: (next: DataModel, about?: string) => void;
}) {
  const t = useTranslations("models.calendar");
  const locale = useLocale();
  const { time } = model;
  const zones = useMemo(() => Intl.supportedValuesOf("timeZone"), []);
  const { weekdays: days, months } = useMemo(() => calendarNames(locale), [locale]);
  if (time === undefined) {
    const hasDates = Object.values(model.tables).some((table) => table.date !== undefined);
    return (
      <div className="flex flex-col items-start gap-3 p-4">
        {hasDates ? (
          <button
            type="button"
            className={buttonSecondary}
            onClick={() => onChange(withCommonDate(model, start))}
          >
            {t("enable")}
          </button>
        ) : (
          <p className="text-muted-foreground">{t("needDates")}</p>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3 p-4">
      <TextField
        label={t("label")}
        value={time.label ?? ""}
        maxLength={DATASET_COLUMN_LABEL_MAX_LENGTH}
        onChange={(e) => {
          const { label: _label, ...rest } = time;
          const label = e.target.value;
          onChange({ ...model, time: label === "" ? rest : { ...rest, label } }, "calendar");
        }}
      />
      <Select
        label={t("zone")}
        value={time.zone}
        onChange={(e) => onChange({ ...model, time: { ...time, zone: e.target.value } })}
      >
        {zones.includes(time.zone) ? null : <option value={time.zone}>{time.zone}</option>}
        {zones.map((zone) => (
          <option key={zone} value={zone}>
            {zone}
          </option>
        ))}
      </Select>
      <Select
        label={t("weekStart")}
        value={String(time.weekStart)}
        onChange={(e) =>
          onChange({ ...model, time: { ...time, weekStart: Number(e.target.value) } })
        }
      >
        {days.map((day, at) => (
          <option key={day} value={at + 1}>
            {day}
          </option>
        ))}
      </Select>
      <Select
        label={t("yearStart")}
        value={String(time.yearStartMonth)}
        onChange={(e) =>
          onChange({ ...model, time: { ...time, yearStartMonth: Number(e.target.value) } })
        }
      >
        {months.map((month, at) => (
          <option key={month} value={at + 1}>
            {month}
          </option>
        ))}
      </Select>
      <p className="text-caption text-muted-foreground">{t("suggested")}</p>
      <button
        type="button"
        className="self-start text-support text-danger underline-offset-4 hover:underline"
        onClick={() => {
          const { time: _time, ...rest } = model;
          onChange(rest);
        }}
      >
        {t("disable")}
      </button>
    </div>
  );
}

"use client";

import { DATASET_COLUMN_LABEL_MAX_LENGTH } from "@mixto/core";
import { calendarNames } from "@mixto/core/calendar";
import { Button, Select, TextField } from "@mixto/ui";
import { useLocale, useTranslations } from "next-intl";
import { useMemo } from "react";
import { askedNames, nameFor } from "@/lib/model-editor/document";
import { Empty, Part, type PartProps } from "./shared";

/** «Calendario»: with which zone and which week the dates of the tables are cut. */
export function CalendarPanel({
  model,
  onChange,
  workspace,
}: PartProps & { workspace: { timezone: string; weekStart: number } }) {
  const t = useTranslations("models.calendar");
  const locale = useLocale();
  const time = model.time;
  const zones = useMemo(() => Intl.supportedValuesOf("timeZone"), []);
  const { weekdays: days, months } = useMemo(() => calendarNames(locale), [locale]);
  const hasDates = Object.values(model.tables).some((table) => table.date !== undefined);

  if (!time) {
    return (
      <Part title={t("title")} intro={t("intro")}>
        {hasDates ? (
          <div className="border-t px-4 py-3">
            <Button
              onClick={() => {
                const label = t("defaultLabel");
                onChange({
                  ...model,
                  time: {
                    label,
                    dimension: nameFor(label, askedNames(model)),
                    zone: workspace.timezone,
                    weekStart: workspace.weekStart,
                    yearStartMonth: 1,
                  },
                });
              }}
            >
              {t("enable")}
            </Button>
          </div>
        ) : (
          <Empty>{t("needDates")}</Empty>
        )}
      </Part>
    );
  }

  return (
    <Part
      title={t("title")}
      intro={t("intro")}
      actions={
        <Button
          variant="ghost"
          onClick={() => {
            const { time: _time, ...rest } = model;
            onChange(rest);
          }}
        >
          {t("disable")}
        </Button>
      }
    >
      <p className="border-t px-4 py-2 text-caption text-muted-foreground">{t("suggested")}</p>
      <div className="grid gap-3 px-4 py-3 sm:grid-cols-2">
        <TextField
          label={t("label")}
          value={time.label ?? ""}
          maxLength={DATASET_COLUMN_LABEL_MAX_LENGTH}
          onChange={(e) => {
            const { label: _label, ...rest } = time;
            onChange({
              ...model,
              time: e.target.value === "" ? rest : { ...rest, label: e.target.value },
            });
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
      </div>
    </Part>
  );
}

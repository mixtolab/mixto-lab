"use client";

import type { DatasetColumn, DatasetSummaryCut, DatasetSummaryOf } from "@mixto/core";
import { calendarNames } from "@mixto/core/calendar";
import { Select } from "@mixto/ui";
import { useLocale, useTranslations } from "next-intl";
import { useMemo } from "react";
import type { ChainDatasetDto } from "@/lib/dataset-api";
import { detailCandidates } from "@/lib/dataset-chain";

type Rule = DatasetSummaryOf["columns"][number];
type Kind = Rule["kind"];
type DetailColumn = ChainDatasetDto["columns"][number];
type Grain = DatasetSummaryCut["grain"];

const KINDS: readonly Kind[] = ["group", "sum", "min", "max", "count"];
const GRAINS: readonly Grain[] = ["hour", "day", "week", "month", "quarter", "year"];
const NUMBERS = new Set(["integer", "decimal", "float"]);
const DATES = new Set(["date", "datetime"]);

/**
 * What a new cutoff starts with: the zone and week of the workspace. They are changed on screen.
 */
export interface CutDefaults {
  timezone: string;
  weekStart: number;
}

function cutOf(grain: Grain, from: DetailColumn, defaults: CutDefaults): DatasetSummaryCut {
  // A date without time is already a day: it has no zone.
  const zone = from.type === "date" ? null : defaults.timezone;
  switch (grain) {
    case "week":
      return { grain, weekStart: defaults.weekStart, zone };
    case "quarter":
    case "year":
      return { grain, yearStartMonth: 1, zone };
    default:
      return { grain, zone };
  }
}

/** The rule of a column on choosing what it brings, with the first detail column that serves it. */
function ruleOf(kind: Kind, column: DatasetColumn, detail: readonly DetailColumn[]): Rule | null {
  if (kind === "count") return { kind, column: column.name, source: null };
  const same = detail.find((from) => from.name === column.name);
  const fits = (from: DetailColumn) => (kind === "sum" ? NUMBERS.has(from.type) : true);
  const source = (same && fits(same) ? same : detail.find(fits))?.name;
  if (source === undefined) return null;
  if (kind === "group") return { kind, column: column.name, source, cut: null };
  return { kind, column: column.name, source };
}

/**
 * «Resumen de»: which dataset this one summarizes, by which columns it groups and which count each
 * one brings.
 */
export function SummaryPanel({
  chain,
  datasetId,
  columns,
  summary,
  problems,
  defaults,
  onChange,
}: {
  chain: readonly ChainDatasetDto[];
  datasetId: string;
  columns: readonly DatasetColumn[];
  summary: DatasetSummaryOf | null;
  problems: readonly { path: string; problem: string }[];
  defaults: CutDefaults;
  onChange: (summary: DatasetSummaryOf | null) => void;
}) {
  const t = useTranslations("datasets.chain.summary");
  const locale = useLocale();
  const zones = useMemo(() => Intl.supportedValuesOf("timeZone"), []);
  const { weekdays, months } = useMemo(() => calendarNames(locale), [locale]);
  const candidates = detailCandidates(chain, datasetId);
  const detail = chain.find((item) => item.datasetId === summary?.datasetId);
  const detailColumns = detail?.columns ?? [];

  const setRule = (column: string, rule: Rule | null) => {
    if (summary === null) return;
    const rest = summary.columns.filter((r) => r.column !== column);
    const next = rule === null ? rest : [...rest, rule];
    const order = columns.map((c) => c.name);
    onChange({
      ...summary,
      columns: next.sort((a, b) => order.indexOf(a.column) - order.indexOf(b.column)),
    });
  };
  // With the detail just chosen nothing is declared: that is asked for, not marked as an error.
  const pending = summary !== null && summary.columns.length === 0;
  const codes = pending ? [] : [...new Set(problems.map((p) => p.problem))];

  return (
    <section className="flex max-w-3xl flex-col gap-4" aria-labelledby="summary-title">
      <div className="flex flex-col gap-1">
        <h3 id="summary-title" className="text-body font-strong">
          {t("title")}
        </h3>
        <p className="text-caption text-muted-foreground">{t("intro")}</p>
      </div>
      <Select
        label={t("detail")}
        value={summary?.datasetId ?? ""}
        onChange={(e) =>
          onChange(e.target.value === "" ? null : { datasetId: e.target.value, columns: [] })
        }
      >
        <option value="">{t("none")}</option>
        {summary !== null && !candidates.some((c) => c.datasetId === summary.datasetId) ? (
          <option value={summary.datasetId}>{detail?.name ?? t("unavailable")}</option>
        ) : null}
        {candidates.map((item) => (
          <option key={item.datasetId} value={item.datasetId}>
            {item.name}
          </option>
        ))}
      </Select>
      {summary !== null && columns.length === 0 ? (
        <p className="text-body text-muted-foreground">{t("noColumns")}</p>
      ) : null}
      {pending && columns.length > 0 ? (
        <p role="status" className="text-body text-muted-foreground">
          {t("pending")}
        </p>
      ) : null}
      {codes.length > 0 ? (
        <ul role="alert" className="flex flex-col gap-1 text-caption text-danger">
          {codes.map((code) => (
            <li key={code}>{t(`problems.${problemKey(code)}`)}</li>
          ))}
        </ul>
      ) : null}
      {summary !== null ? (
        <ul className="flex flex-col gap-3">
          {columns.map((column) => {
            const rule = summary.columns.find((r) => r.column === column.name);
            const from = detailColumns.find((c) => c.name === rule?.source);
            const cut = rule?.kind === "group" ? rule.cut : null;
            const named = (label: string) => t("forColumn", { label, column: column.name });
            return (
              <li key={column.name} className="flex flex-col gap-2 rounded-theme border p-3">
                <p className="break-words text-body font-emphasis">{column.name}</p>
                <div className="grid gap-3 @lg:grid-cols-3">
                  <Select
                    label={t("brings")}
                    aria-label={named(t("brings"))}
                    value={rule?.kind ?? ""}
                    onChange={(e) => {
                      const kind = KINDS.find((k) => k === e.target.value);
                      setRule(
                        column.name,
                        kind === undefined ? null : ruleOf(kind, column, detailColumns),
                      );
                    }}
                  >
                    <option value="">{t("kinds.none")}</option>
                    {KINDS.map((kind) => (
                      <option key={kind} value={kind}>
                        {t(`kinds.${kind}`)}
                      </option>
                    ))}
                  </Select>
                  {rule ? (
                    <Select
                      label={t("source")}
                      aria-label={named(t("source"))}
                      value={rule.source ?? ""}
                      onChange={(e) => {
                        const source = e.target.value;
                        if (rule.kind === "count") {
                          setRule(column.name, { ...rule, source: source || null });
                        } else if (rule.kind === "group") {
                          // The cutoff belongs to the chosen column: with another, it is chosen
                          // again.
                          setRule(column.name, { ...rule, source, cut: null });
                        } else {
                          setRule(column.name, { ...rule, source });
                        }
                      }}
                    >
                      {rule.kind === "count" ? <option value="">{t("allRows")}</option> : null}
                      {rule.source !== null && from === undefined ? (
                        <option value={rule.source}>{rule.source}</option>
                      ) : null}
                      {detailColumns.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                    </Select>
                  ) : null}
                  {rule?.kind === "group" && from !== undefined && DATES.has(from.type) ? (
                    <Select
                      label={t("cut")}
                      aria-label={named(t("cut"))}
                      value={cut?.grain ?? ""}
                      onChange={(e) => {
                        const grain = GRAINS.find((g) => g === e.target.value);
                        setRule(column.name, {
                          ...rule,
                          cut: grain === undefined ? null : cutOf(grain, from, defaults),
                        });
                      }}
                    >
                      <option value="">{t("grains.none")}</option>
                      {GRAINS.filter((g) => g !== "hour" || from.type === "datetime").map(
                        (grain) => (
                          <option key={grain} value={grain}>
                            {t(`grains.${grain}`)}
                          </option>
                        ),
                      )}
                    </Select>
                  ) : null}
                </div>
                {rule?.kind === "group" && cut !== null && from !== undefined ? (
                  <div className="grid gap-3 @lg:grid-cols-3">
                    {from.type === "datetime" ? (
                      <Select
                        label={t("zone")}
                        aria-label={named(t("zone"))}
                        value={cut.zone ?? ""}
                        onChange={(e) =>
                          setRule(column.name, {
                            ...rule,
                            cut: { ...cut, zone: e.target.value || null },
                          })
                        }
                      >
                        <option value="">{t("zoneAsIs")}</option>
                        {cut.zone !== null && !zones.includes(cut.zone) ? (
                          <option value={cut.zone}>{cut.zone}</option>
                        ) : null}
                        {zones.map((zone) => (
                          <option key={zone} value={zone}>
                            {zone}
                          </option>
                        ))}
                      </Select>
                    ) : null}
                    {cut.grain === "week" ? (
                      <Select
                        label={t("weekStart")}
                        aria-label={named(t("weekStart"))}
                        value={String(cut.weekStart)}
                        onChange={(e) =>
                          setRule(column.name, {
                            ...rule,
                            cut: { ...cut, weekStart: Number(e.target.value) },
                          })
                        }
                      >
                        {weekdays.map((day, at) => (
                          <option key={day} value={at + 1}>
                            {day}
                          </option>
                        ))}
                      </Select>
                    ) : null}
                    {cut.grain === "quarter" || cut.grain === "year" ? (
                      <Select
                        label={t("yearStart")}
                        aria-label={named(t("yearStart"))}
                        value={String(cut.yearStartMonth)}
                        onChange={(e) =>
                          setRule(column.name, {
                            ...rule,
                            cut: { ...cut, yearStartMonth: Number(e.target.value) },
                          })
                        }
                      >
                        {months.map((month, at) => (
                          <option key={month} value={at + 1}>
                            {month}
                          </option>
                        ))}
                      </Select>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

const PROBLEMS = [
  "summary_column_missing",
  "summary_column_ambiguous",
  "duplicate_name",
  "summary_not_a_number",
  "summary_grain_not_date",
  "summary_zone_unknown",
  "summary_without_row_count",
] as const;

const problemKey = (code: string): (typeof PROBLEMS)[number] | "unknown" =>
  PROBLEMS.find((known) => known === code) ?? "unknown";

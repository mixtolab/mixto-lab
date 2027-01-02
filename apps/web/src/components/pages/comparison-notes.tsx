"use client";

import { granularityVariable, type Page, pageDocument } from "@mixto/core";
import { zoneClock } from "@mixto/core/zone-clock";
import type { WidgetResult } from "@mixto/widgets";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { inputClass } from "@/components/forms/classes";
import { parseDocument, writeDocument } from "@/lib/page-editor/document";
import type { EditorDataset } from "@/lib/page-editor/model";
import type { PageDataState } from "@/lib/viewer/data-state";

/** A hint for the editor only. This never supplies a unit to the engine. */
export function looksWeekly(result: WidgetResult, timeZone?: string): boolean {
  const at = result.columns.findIndex(
    (column) => column.type === "date" || column.type === "datetime",
  );
  if (at < 0) return false;
  let first: string | undefined;
  let weekday: number | undefined;
  let repeated = false;
  let clock: ReturnType<typeof zoneClock> | undefined;
  for (const row of result.rows) {
    const value = row[at];
    if (typeof value !== "string") continue;
    let day = value.slice(0, 10);
    if (value.endsWith("Z")) {
      if (!timeZone) return false;
      clock ??= zoneClock(timeZone);
      const instant = Date.parse(value);
      if (!Number.isFinite(instant)) return false;
      day = clock.dateAt(instant);
    }
    const current = new Date(day).getUTCDay();
    first ??= day;
    weekday ??= current;
    if (weekday !== current) return false;
    if (day !== first) repeated = true;
  }
  const comparison = result.comparison;
  return (
    repeated ||
    (first !== undefined &&
      comparison !== undefined &&
      !("failed" in comparison) &&
      comparison.periods !== null &&
      first < comparison.periods.current.from)
  );
}

function readPage(text: string): Page | null {
  try {
    return pageDocument.parse(parseDocument(text)).value;
  } catch {
    // A page that needs repair can still be opened in the document editor.
    return null;
  }
}

export function ComparisonNotes({
  datasets,
  written,
  data,
  timeZone,
  disabled,
  edit,
}: {
  /** The page as it is written, saved or not: the preview draws it at once (ADR 0329). */
  written: string;
  datasets?: readonly EditorDataset[];
  data: PageDataState;
  timeZone: string | undefined;
  disabled: boolean;
  edit: (text: string) => void;
}) {
  const t = useTranslations("pages.editor");
  const levels = useTranslations("pages.gallery.levels");
  const page = useMemo(() => readPage(written), [written]);
  return useMemo(
    () =>
      page?.widgets.flatMap((widget) => {
        const binding = widget.data;
        const state = data[widget.id];
        if (
          !binding ||
          state?.kind !== "ready" ||
          granularityVariable(binding.params, page.variables)
        )
          return [];
        const dataset = datasets?.find((d) => d.id === page.datasets[binding.dataset]?.id);
        const results = [
          { extra: null, result: state.data.main },
          ...Object.entries(state.data.extra).map(([extra, result]) => ({ extra, result })),
        ];
        return results.map(({ extra, result }) => {
          const target = extra === null ? binding : binding.extra?.[extra];
          const compare = target?.compare;
          const range = dataset?.parameters.find(
            (p) =>
              p.type === "date_range" && (!compare?.rangeParam || compare.rangeParam === p.name),
          );
          if (
            !compare ||
            dataset?.columns.some((c) => c.name === range?.column && c.dateUnit) ||
            compare.unit ||
            compare.against.kind === "measure" ||
            !looksWeekly(result, timeZone)
          )
            return null;
          const name = [widget.title ?? widget.id, extra].filter(Boolean).join(" · ");
          const choose = (unit: string) => {
            if (unit !== "week" && unit !== "day") return;
            const next = structuredClone(page);
            const data = next.widgets.find((w) => w.id === widget.id)?.data;
            const selected = extra === null ? data : data?.extra?.[extra];
            if (!selected?.compare) return;
            selected.compare.unit = unit;
            edit(writeDocument(pageDocument.serialize(next)));
          };
          return (
            <div
              key={JSON.stringify([widget.id, extra])}
              className="flex min-h-control shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1 text-body"
            >
              <p className="min-w-0 flex-1 basis-60" role="note">
                {t("weeklyHint", { name })}
              </p>
              <select
                className={`${inputClass} max-w-48`}
                aria-label={t("comparisonUnit", { name })}
                disabled={disabled}
                defaultValue=""
                onChange={(event) => choose(event.target.value)}
              >
                <option value="" disabled>
                  {levels("raw")}
                </option>
                <option value="week">{levels("week")}</option>
                <option value="day">{levels("day")}</option>
              </select>
            </div>
          );
        });
      }),
    [page, data, datasets, timeZone, disabled, edit, t, levels],
  );
}

"use client";

import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { barsIn, NO_BAR, rangeEnds, type SketchedColumn } from "@/lib/dataset-table/column-sketch";
import { barsOf, type Look } from "@/lib/dataset-table/looking";
import { useAppFormat } from "@/lib/use-format";
import { barsToTouch, ColumnBars, countsOf, type OnBars } from "./column-bars";

/**
 * What a column brings, in a few words, under its drawing (ADR 0359). They are what is read out
 * loud of the column; the drawing says the same.
 */
export function ColumnCaption({
  sketched,
  write,
  chosen = null,
}: {
  /** `null`: it is being worked out. */
  sketched: SketchedColumn | null;
  /** A value as the column writes it. */
  write: (value: unknown) => string;
  /** What of it is being looked at, which is then what matters of the column. */
  chosen?: string | null;
}) {
  const t = useTranslations("datasets.table.sketch");
  const format = useAppFormat();
  const caption = (): string => {
    if (sketched === null) return "";
    const { sketch } = sketched;
    if (sketch.kind === "none") return sketch.empty > 0 ? t("allEmpty") : "";
    if (sketch.kind === "range") {
      const [min, max] = [write(sketch.min), write(sketch.max)];
      return min === max ? t("always", { value: min }) : t("range", rangeEnds(min, max));
    }
    const [first] = sketch.top;
    if (first === undefined) return "";
    if (sketch.distinct === 1) return t("always", { value: write(first.value) });
    if (first.count === 1) return t("allDistinct");
    return t("most", {
      value: write(first.value),
      share: format.percent(first.count / sketch.filled, 0),
    });
  };
  return (
    <span
      className={`block h-4 truncate text-caption ${chosen === null ? "font-regular text-muted-foreground" : "font-emphasis text-primary"}`}
    >
      {chosen ?? caption()}
    </span>
  );
}

/** The bars of a column, only to be seen. */
export function ColumnDrawing({
  sketched,
  arrives = false,
}: {
  sketched: SketchedColumn | null;
  /** Its values are coming in: its bars grow with them. */
  arrives?: boolean;
}) {
  const counts = sketched === null ? null : countsOf(sketched.sketch);
  const top = Math.max(...(counts ?? []));
  return (
    <span aria-hidden className="flex h-9 items-end gap-px">
      {counts?.map((count, at) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: each bar is its place
          key={at}
          className={`min-w-0 flex-1 rounded-t-[1px] bg-primary/30 ${arrives ? "grow-bar" : ""}`}
          // What has some row is seen, however few they are.
          style={{ height: count === 0 ? 0 : `max(2px, ${(count / top) * 100}%)` }}
        />
      ))}
    </span>
  );
}

/** The bars of a column, each one to look at its rows. Nothing, if there are none to touch. */
export function TouchDrawing({
  name,
  sketched: { sketch, places },
  look,
  looked,
  say,
  onBars,
}: {
  name: string;
  sketched: SketchedColumn;
  /** What of it is being looked at. */
  look: Look | null;
  /** The place of each row that is looked at; `null`: all of them are seen. */
  looked: Uint32Array | null;
  say: (bar: number) => string;
  onBars: OnBars;
}) {
  const t = useTranslations("datasets.table.looking");
  const seen = useMemo(() => {
    if (looked === null) return null;
    const counts = new Uint32Array(barsIn(sketch));
    for (const row of looked) {
      const bar = places[row] ?? NO_BAR;
      if (bar !== NO_BAR) counts[bar] = (counts[bar] ?? 0) + 1;
    }
    return counts;
  }, [looked, places, sketch]);
  const bars = useMemo(
    () => barsToTouch(sketch, say, look === null ? [] : barsOf(look, sketch), seen),
    [sketch, say, look, seen],
  );
  if (bars === null) return null;
  return (
    <ColumnBars label={t("bars", { name })} bars={bars} total={places.length} onBars={onBars} />
  );
}

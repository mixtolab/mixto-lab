import type { WidgetColumn, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { Bar, barShare, maxAbsOf } from "@mixto/widgets-kit/bar";
import { periodName } from "@mixto/widgets-kit/compared-name";
import { ComparisonNote, type ComparisonNoteProps } from "@mixto/widgets-kit/comparison-note";
import { Delta } from "@mixto/widgets-kit/delta";
import { type Contrast, measureOf, sidesOf } from "@mixto/widgets-kit/figures";
import { pickRows, sortedBy } from "@mixto/widgets-kit/gathered";
import { columnLabel } from "@mixto/widgets-kit/name";
import {
  comparedValue,
  comparisonFailed,
  comparisonPending,
  writers as makeWriters,
  slotIndex,
  toNumber,
  type Writers,
} from "@mixto/widgets-kit/numbers";
import { PLOT_NOTE } from "@mixto/widgets-kit/plot-columns";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { About, Compact } from "./compact";
import { Lines } from "./lines";
import { type RankingOptions, readOptions } from "./options";

/** With which shape the place of a line and the count of those not shown are written: an integer. */
const COUNT: WidgetColumn = { name: "", type: "integer", role: null };

/**
 * The rows in the order whoever builds the page asked for (ADR 0366). When some did not arrive, the
 * order they came in is the one that says who is here: another one would call first who is not.
 */
function inOrder(main: WidgetResult, { order }: RankingOptions): WidgetResult {
  const names = main.rows.length - (main.restRow === null ? 0 : 1);
  if (order === "given" || main.truncated || main.rowsBeforeLimit > names) return main;
  return pickRows(main, sortedBy(main, measureOf(main, "value", 0).values, order === "highest"));
}

/** What each value is compared with: the period of the query first, and then the other measure. */
function contrastIn(
  main: WidgetResult,
  chosen: RankingOptions,
  write: Writers,
  t: Parameters<typeof periodName>[3],
): Contrast | null {
  const own = measureOf(main, "value", 0);
  const period = periodName(main, chosen.showPeriods, write, t, chosen.comparedName);
  const values = main.rows.map((_, row) => comparedValue(main, row, main.slots.value?.[0] ?? ""));
  if (period && values.some((value) => toNumber(value) !== null)) {
    return {
      key: "comparison",
      ...period,
      ...sidesOf(main),
      position: null,
      column: own.column,
      values,
    };
  }
  const other = measureOf(main, "against", 0);
  // In another currency or unit there is no difference to say.
  if (!other.column || !write.comparable(own.column, other.column)) return null;
  const name = chosen.comparedName || columnLabel(other.column, other.column.name);
  return { key: "against", name, lead: name, position: null, ...other };
}

/**
 * The ranking list (ADR 0191). Since version 4 (ADR 0366) each name is a line with its figures in
 * columns; the lists made before keep theirs: the place, the name (which breaks into lines, is never
 * cut), the value and, below, the bar against the largest of those shown and the change against its
 * comparison. The first `limit` are shown; if more arrive, the list says how many are left out. The
 * «rest» row does not compete: it goes at the end, without place or bar. States are drawn by the
 * viewer; every text comes from the language keys, every number from the format function and every
 * color from the theme.
 */
export default function RankingList({ data, format, options }: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.rankingList");
  const f = useTranslations("widgets.figures");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const write = useMemo(() => makeWriters(format), [format]);
  const given = data?.main;
  const main = useMemo(() => (given ? inOrder(given, chosen) : null), [given, chosen]);
  if (!data || !main) return null;
  const labelAt = slotIndex(main, "label");
  const valueAt = slotIndex(main, "value");
  if (labelAt < 0 || valueAt < 0) {
    return <p className="m-0 text-body text-muted-foreground">{t("empty")}</p>;
  }
  if (chosen.look === "compact") {
    return <Compact given={{ ...data, main }} chosen={chosen} write={write} />;
  }
  const contrast = contrastIn(main, chosen, write, f);
  if (chosen.look === "lines") {
    return (
      <>
        <About given={data} chosen={chosen} write={write} />
        <Lines main={main} chosen={chosen} contrast={contrast} write={write} />
      </>
    );
  }
  const period = contrast?.key === "comparison" ? contrast : null;
  const pending = period !== null && comparisonPending(main);
  const againstAt = slotIndex(main, "against");
  // One made before says only the change: what it is against goes if whoever builds the page asked.
  const against =
    contrast && (period !== null || chosen.comparedName !== "")
      ? shared("versus", { value: contrast.lead })
      : null;
  const valueColumn = main.columns[valueAt];
  const name = write.of(main.columns[labelAt]);
  const value = write.value(valueColumn, chosen, chosen.signed);
  const count = write.of(COUNT);

  const ranked = main.rows.map((row, at) => ({ row, at })).filter(({ at }) => at !== main.restRow);
  const shown = ranked.slice(0, chosen.limit);
  const rest = main.restRow === null ? undefined : main.rows[main.restRow];
  const left = ranked.length - shown.length;
  const maxAbs = maxAbsOf(shown.map(({ row }) => row[valueAt]));
  const total = totalOf(main, valueAt);
  const share = (row: readonly unknown[]) => {
    const part = toNumber(row[valueAt]);
    if (!chosen.showShare || total === null || part === null) return null;
    return (
      <span className="numeric w-14 shrink-0 text-right text-caption text-muted-foreground">
        {write.share(part / total)}
      </span>
    );
  };
  const labels = {
    up: shared("delta.up"),
    down: shared("delta.down"),
    flat: shared("delta.flat"),
    missing: shared("delta.missing"),
  };
  const tones = { good: shared("tone.good"), bad: shared("tone.bad") };

  const change = (row: readonly unknown[], at: number) => {
    if (!chosen.showChange || (period === null && againstAt < 0)) return null;
    const delta = write.change(
      valueColumn,
      chosen,
      row[valueAt],
      period ? period.values[at] : row[againstAt],
      period ? period.column : main.columns[againstAt],
      chosen.changeDecimals ?? undefined,
    );
    return (
      <Delta
        change={delta.change}
        text={delta.points ? shared("points", { value: delta.text }) : delta.text}
        goodWhen={chosen.goodWhen}
        pending={pending && !chosen.judgeOpenPeriod}
        labels={labels}
        tones={tones}
        note={against}
      />
    );
  };

  const line = "flex min-w-0 items-baseline gap-3";
  const figure = "numeric ml-auto shrink-0 text-body font-emphasis";

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      {chosen.showChange && comparisonFailed(main) ? (
        <ComparisonNote result={main} write={write} t={shared as ComparisonNoteProps["t"]} />
      ) : chosen.showChange && pending ? (
        <p className={PLOT_NOTE}>{f("open")}</p>
      ) : null}
      <ol aria-label={t("label")} className="m-0 flex min-w-0 list-none flex-col p-0">
        {shown.map(({ row, at }, place) => (
          <li key={at} data-enter="row" className="flex min-w-0 gap-3 py-2">
            {chosen.showPosition ? (
              <span className="numeric w-6 shrink-0 text-right text-body text-muted-foreground">
                {count(place + 1)}
              </span>
            ) : null}
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className={line}>
                <span className="min-w-0 break-words text-body">{name(row[labelAt])}</span>
                <span className={figure}>{value(row[valueAt])}</span>
                {share(row)}
              </div>
              {chosen.showBar ? (
                <Bar
                  share={barShare(row[valueAt], maxAbs)}
                  accent={chosen.accent}
                  className="h-1 w-full"
                />
              ) : null}
              {change(row, at)}
            </div>
          </li>
        ))}
      </ol>
      {rest ? (
        <div data-rest="" className={`${line} text-muted-foreground`}>
          <span className="min-w-0 break-words text-body">{name(rest[labelAt])}</span>
          <span className={figure}>{value(rest[valueAt])}</span>
          {share(rest)}
        </div>
      ) : null}
      {left > 0 ? (
        <p className="m-0 text-caption text-muted-foreground">
          {t("more", { count: left, text: count(left) })}
        </p>
      ) : null}
      {chosen.showTotal && total !== null ? (
        <div data-total="" className={`${line} border-t-(length:--mx-border-thin) pt-2`}>
          <span className="text-body text-muted-foreground">{t("total")}</span>
          <span className={figure}>{value(total)}</span>
        </div>
      ) : null}
    </div>
  );
}

/**
 * What the values add up to, or `null` if adding them would not say anything true: only sums and
 * counts add up, only with every row in hand, and a share needs parts that are not negative.
 */
function totalOf(main: WidgetResult, valueAt: number): number | null {
  const agg = main.columns[valueAt]?.agg;
  if ((agg !== "sum" && agg !== "count") || main.truncated) return null;
  let total = 0;
  for (const row of main.rows) {
    const part = toNumber(row[valueAt]);
    if (part === null || part < 0) return null;
    total += part;
  }
  return total > 0 ? total : null;
}

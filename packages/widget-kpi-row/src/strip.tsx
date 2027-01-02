/**
 * The row as a compact strip (ADR 0311 and 0422): equal cells that touch the edges of their card,
 * each with its name, its figure with its change beside it, and one line that says against what, or
 * how it is going. A cell reads a value, or counts how many things (`members`) or moments (`steps`)
 * reached their goal. It is small: up to twelve go in two lines of a page, and a narrow cell piles
 * them in a column.
 */
import { deltaDirection, deltaTone, Glyph } from "@mixto/ui";
import type { WidgetData, WidgetFormatEnvironment, WidgetResult } from "@mixto/widgets";
import { CellBeside, useTitled } from "@mixto/widgets-kit/cell-head";
import { ACCENT_STROKE } from "@mixto/widgets-kit/choices";
import { comparedName, periodName } from "@mixto/widgets-kit/compared-name";
import { notCompared } from "@mixto/widgets-kit/comparison-note";
import { PICK_PLACE, PICKED_PLACE, type PointSelection } from "@mixto/widgets-kit/control";
import { type CountUp, countUp } from "@mixto/widgets-kit/entrance";
import { FIGURE_ON_PAGE, Figure } from "@mixto/widgets-kit/figure";
import {
  CLOSE_FROM,
  type GoalStep,
  goalComparable,
  goalSteps,
  inTime,
  reaches,
  streak,
} from "@mixto/widgets-kit/goal";
import { columnLabel } from "@mixto/widgets-kit/name";
import {
  comparedValue,
  comparisonFailed,
  comparisonPending,
  oneForm,
  slotIndex,
  toNumber,
  type Writers,
} from "@mixto/widgets-kit/numbers";
import { periodText } from "@mixto/widgets-kit/period";
import { EDGE_TO_EDGE } from "@mixto/widgets-kit/plot-columns";
import { extremes, trendOf } from "@mixto/widgets-kit/spark";
import { Sparkline } from "@mixto/widgets-kit/sparkline";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { type CountOptions, DEFAULT_INDICATOR, type RowOptions } from "./options";

type Tone = "good" | "bad" | "plain";
interface Line {
  readonly text: string;
  readonly tone: Tone;
}
/** How much it changed, and what it is compared with; either may be missing. */
interface Change {
  readonly beside: Line | null;
  readonly under: Line | null;
}
interface Cell {
  readonly id: string;
  readonly name: ReactNode;
  readonly icon: CountOptions["icon"];
  readonly figure: string;
  readonly count?: CountUp | undefined;
  /** What the figure is part of («of 12»). */
  readonly of?: string | undefined;
  readonly beside?: Line | null | undefined;
  readonly line: Line | null;
  readonly drawing?: ReactNode;
}

const TONE: Readonly<Record<Tone, string>> = {
  good: "text-trend-up",
  bad: "text-trend-down",
  plain: "text-muted-foreground",
};

/** Names listed one by one in a line; with more, it says how many. */
const MAX_LISTED = 3;

/**
 * How many go side by side. Up to six, all of them as soon as they fit; more go in two lines of a
 * page, and in one only if it is very wide. Tailwind has to see each name whole.
 */
const COLUMNS: Readonly<Record<number, string>> = {
  1: "",
  2: "@cell-md:grid-cols-2",
  3: "@cell-lg:grid-cols-3",
  4: "@cell-md:grid-cols-2 @cell-xl:grid-cols-4",
  5: "@cell-md:grid-cols-2 @cell-lg:grid-cols-3 @cell-2xl:grid-cols-5",
  6: "@cell-md:grid-cols-2 @cell-lg:grid-cols-3 @cell-3xl:grid-cols-6",
  7: "@cell-md:grid-cols-2 @cell-xl:grid-cols-4 @cell-4xl:grid-cols-7",
  8: "@cell-md:grid-cols-2 @cell-xl:grid-cols-4 @cell-4xl:grid-cols-8",
  9: "@cell-md:grid-cols-2 @cell-lg:grid-cols-3 @cell-2xl:grid-cols-5",
  10: "@cell-md:grid-cols-2 @cell-lg:grid-cols-3 @cell-2xl:grid-cols-5",
  11: "@cell-md:grid-cols-2 @cell-lg:grid-cols-3 @cell-xl:grid-cols-4 @cell-3xl:grid-cols-6",
  12: "@cell-md:grid-cols-2 @cell-lg:grid-cols-3 @cell-xl:grid-cols-4 @cell-3xl:grid-cols-6",
  // With the two that are counted.
  13: "@cell-md:grid-cols-2 @cell-xl:grid-cols-4 @cell-4xl:grid-cols-7",
  14: "@cell-md:grid-cols-2 @cell-xl:grid-cols-4 @cell-4xl:grid-cols-7",
};

export function Strip({
  given,
  chosen,
  write,
  writtenIn,
  selection,
}: {
  given: WidgetData;
  chosen: RowOptions;
  write: Writers;
  writtenIn: WidgetFormatEnvironment;
  selection: PointSelection | null;
}) {
  const t = useTranslations("widgets.kpiRow");
  const s = useTranslations("widgets.kpiRow.strip");
  const shared = useTranslations("widgets.shared");
  const figures = useTranslations("widgets.figures");
  const titled = useTitled();
  const main = given.main;
  const whole = write.of({ name: "", type: "integer", role: null });

  /** What the other period was worth and which one it is: «29,593 in 2025», or only which one. */
  const against = (value: string | null): string => {
    const comparison = main.comparison && "periods" in main.comparison ? main.comparison : null;
    const periods = comparison?.periods;
    const other = periods?.comparison;
    if (!other || !chosen.showPeriods) {
      const name = periodName(main, false, write, figures)?.name ?? figures("against.other");
      if (value !== null) return s("baseNamed", { value, name });
      const kind = comparison ? comparedName(comparison, main, false).kind : "other";
      return s("periodNamed", { kind, name });
    }
    const { text: period, whole } = periodText(other, writtenIn);
    const said =
      value === null
        ? s("periodIn", { period })
        : s(whole ? "baseIn" : "baseOn", { value, period });
    // While days are missing, one that is whole is not the same stretch: the line says so.
    return periods.inProgress && periods.samePoint !== true ? s("baseWhole", { base: said }) : said;
  };

  /**
   * Several figures compared with one period: it is said once, beside the title, and each cell is a
   * line shorter. One with a measure of its own to be compared with leaves each saying its own.
   */
  const names = main.slots.values ?? [];
  const together =
    titled &&
    chosen.showChange &&
    names.length > 1 &&
    names.every((_, position) => slotIndex(main, "against", position) < 0) &&
    names.some((name) => comparedValue(main, 0, name) !== undefined);

  const seen = new Map<string, number>();
  const cells: Cell[] = names.map((name, position) => {
    const times = (seen.get(name) ?? 0) + 1;
    seen.set(name, times);
    const own = chosen.indicators[position] ?? DEFAULT_INDICATOR;
    const at = slotIndex(main, "values", position);
    const column = main.columns[at];
    const value = main.rows[0]?.[at];
    const form = oneForm({ ...own, abbreviate: chosen.abbreviate }, [value]);
    const writeValue = write.value(column, form);
    const title = own.label || columnLabel(column, name);

    /** How much is over or short of its goal, if the page brings it. */
    const gapLine = (): Line | null => {
      const gapAt = own.gap === null ? -1 : slotIndex(main, "gap", own.gap);
      const gap = toNumber(main.rows[0]?.[gapAt]);
      if (gap === null) return null;
      const amount = write.value(
        main.columns[gapAt],
        oneForm({ format: "auto", decimals: own.gapDecimals, abbreviate: chosen.abbreviate }, [
          gap,
        ]),
      )(Math.abs(gap));
      if (gap === 0) return { text: s("even"), tone: "good" };
      return gap < 0
        ? { text: s("short", { amount }), tone: "bad" }
        : { text: s("over", { amount }), tone: "good" };
    };

    const changed = (): Change => {
      const nothing = { beside: null, under: null };
      if (!chosen.showChange) return nothing;
      const measureAt = slotIndex(main, "against", position);
      const previous = measureAt < 0 ? comparedValue(main, 0, name) : main.rows[0]?.[measureAt];
      if (previous === undefined) {
        return comparisonFailed(main)
          ? { beside: null, under: { text: notCompared(main, shared), tone: "plain" } }
          : nothing;
      }
      const baseColumn = measureAt < 0 ? column : main.columns[measureAt];
      const delta = write.change(column, form, value, previous, baseColumn);
      if (delta.change === null) {
        return { beside: null, under: { text: shared("delta.missing"), tone: "plain" } };
      }
      const pending = measureAt < 0 && !chosen.judgeOpenPeriod && comparisonPending(main);
      const judged = deltaTone(
        deltaDirection(delta.change, null),
        pending ? "neither" : own.goodWhen,
      );
      const base = write.value(baseColumn, form)(previous);
      const before = chosen.showComparedValue ? base : null;
      const versus = before === null ? null : shared("versus", { value: before });
      const text = measureAt >= 0 ? versus : together ? before : against(before);
      return {
        beside: {
          text: delta.points ? shared("points", { value: delta.text }) : delta.text,
          tone: judged === "success" ? "good" : judged === "danger" ? "bad" : "plain",
        },
        under: text === null ? null : { text, tone: "plain" },
      };
    };
    const change = changed();

    /** How it is coming along, where the cell has room for it. */
    const history = chosen.showTrend ? given.extra.trend : undefined;
    const trend = trendOf(history, position);
    const [first, last] = [trend?.points[0], trend?.points.at(-1)];
    const { low, high } = extremes(trend?.points ?? []);
    const drawing = (): ReactNode => {
      if (!history || !trend || !first || !last) return null;
      const writePoint = write.value(history.columns[trend.valueColumn], form);
      return (
        <Sparkline
          trend={trend}
          columns={history.columns}
          summary={shared("trendSummary", {
            from: writePoint(first.raw),
            to: writePoint(last.raw),
            min: writePoint(low?.raw),
            max: writePoint(high?.raw),
          })}
          caption={shared("trendCaption")}
          writeAxis={write.of(history.columns[trend.axisColumn])}
          writeValue={writePoint}
          accent={ACCENT_STROKE[own.accent]}
          smooth={chosen.smooth}
          className="hidden h-6 w-14 shrink-0 self-end @cell-sm:block"
        />
      );
    };

    return {
      id: `${name}:${times}`,
      name: selection ? (
        <button
          type="button"
          aria-pressed={selection.isChosen(name)}
          onClick={() => selection.pick(0, name)}
          className={PICK_PLACE}
        >
          {title}
        </button>
      ) : (
        title
      ),
      icon: own.icon,
      figure: writeValue(value),
      count: countUp(value, writeValue),
      beside: change.beside,
      line: gapLine() ?? change.under,
      drawing: drawing(),
    };
  });

  const counted = (
    id: "members" | "steps",
    result: WidgetResult,
    steps: readonly GoalStep[],
    line: Line | null,
  ): Cell => {
    const reached = steps.filter(reaches).length;
    return {
      id,
      name: chosen[id].label || columnLabel(result.columns[slotIndex(result, "goal")], t(id)),
      icon: chosen[id].icon,
      figure: whole(reached),
      count: countUp(reached, whole),
      of: s("of", { total: whole(steps.length) }),
      line,
    };
  };

  /** Who is missing: those close to it and those that are not. */
  const missing = (result: WidgetResult, steps: readonly GoalStep[]): Line => {
    const left = steps.filter((step) => !reaches(step));
    if (left.length === 0) return { text: s("all"), tone: "good" };
    if (left.length > MAX_LISTED) {
      return { text: s("behind", { text: whole(left.length) }), tone: "plain" };
    }
    const nameAt = slotIndex(result, "name");
    const writeName = write.of(result.columns[nameAt]);
    const names = (some: readonly GoalStep[]) =>
      write.list(some.map((step) => writeName(result.rows[step.row]?.[nameAt])));
    const close = left.filter((step) => step.share >= CLOSE_FROM);
    const far = left.filter((step) => step.share < CLOSE_FROM);
    if (far.length === 0) {
      return { text: s("close", { names: names(close), count: close.length }), tone: "plain" };
    }
    if (close.length === 0) {
      return { text: s("far", { names: names(far), count: far.length }), tone: "plain" };
    }
    return {
      text: s("closeAndFar", {
        close: names(close),
        closeCount: close.length,
        far: names(far),
        farCount: far.length,
      }),
      tone: "plain",
    };
  };

  /** How the last ones went, which is what the count by itself does not say. */
  const lately = (steps: readonly GoalStep[]): Line => {
    const { reached, length } = streak(steps);
    if (length === steps.length && reached) return { text: s("everyOne"), tone: "good" };
    if (length > 1) {
      const text = whole(length);
      return reached
        ? { text: s("lastInRow", { text }), tone: "good" }
        : { text: s("noneInRow", { text }), tone: "bad" };
    }
    return { text: s(reached ? "lastOne" : "notLastOne"), tone: "plain" };
  };

  /** A count of goals in another currency or unit: no number, and why. */
  const notCounted = (id: "members" | "steps", result: WidgetResult): Cell => ({
    id,
    name: chosen[id].label || columnLabel(result.columns[slotIndex(result, "goal")], t(id)),
    icon: chosen[id].icon,
    figure: whole(null),
    line: { text: shared("goalNotComparable"), tone: "plain" },
  });

  const { members, steps } = given.extra;
  if (members && !goalComparable(members, write.comparable)) {
    cells.push(notCounted("members", members));
  } else if (members) {
    const reached = goalSteps(members, write.comparable);
    if (reached.length > 0) {
      cells.push(counted("members", members, reached, missing(members, reached)));
    }
  }
  if (steps && !goalComparable(steps, write.comparable)) {
    cells.push(notCounted("steps", steps));
  } else if (steps) {
    const reached = inTime(steps, goalSteps(steps, write.comparable));
    if (reached.length > 0) cells.push(counted("steps", steps, reached, lately(reached)));
  }
  if (cells.length === 0) {
    return <p className="m-0 text-body text-muted-foreground">{t("empty")}</p>;
  }

  return (
    <div
      className={`@container flex min-w-0 flex-1 flex-col ${titled ? EDGE_TO_EDGE : "in-data-mx-cell:-m-card"}`}
    >
      {together ? (
        <CellBeside>
          <p className="numeric m-0 text-support text-muted-foreground">{against(null)}</p>
        </CellBeside>
      ) : null}
      {/* Each cell brings the line after it and the one under it, and the box cuts those of its edges:
          they hold however the cells break, and a last line that is not full ends where its cells do. */}
      <div
        className={`flex flex-1 flex-col overflow-hidden ${titled ? "border-t-(length:--mx-border-thin)" : "rounded-theme-large"}`}
      >
        <dl
          className={`m-0 -mr-(--mx-border-thin) -mb-(--mx-border-thin) grid flex-1 grid-cols-1 ${COLUMNS[cells.length] ?? ""}`}
        >
          {cells.map((cell) => (
            <div
              key={cell.id}
              data-strip={cell.id}
              // The names of a line share their height, and so do the figures: one that takes two lines
              // does not move its figure from that of the others.
              className={`relative row-span-2 grid min-w-0 grid-rows-subgrid gap-y-0 border-r-(length:--mx-border-thin) border-b-(length:--mx-border-thin) px-card py-1.25 ${PICKED_PLACE}`}
            >
              <dt className="flex min-w-0 items-center gap-1.5 self-end text-caption text-muted-foreground">
                {cell.icon ? <Glyph name={cell.icon} className="size-3.5 shrink-0" /> : null}
                <span className="min-w-0 break-words">{cell.name}</span>
              </dt>
              <dd data-enter="column" className="@container m-0 min-w-0">
                <div className="flex items-start gap-3">
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="flex flex-wrap items-baseline gap-x-2">
                      <Figure
                        text={cell.figure}
                        count={cell.count}
                        size={FIGURE_ON_PAGE}
                        wholeUnit
                      />
                      {cell.of ? (
                        <span className="numeric text-body text-muted-foreground">{cell.of}</span>
                      ) : null}
                      {cell.beside ? (
                        <span
                          data-tone={cell.beside.tone}
                          className={`numeric text-support font-emphasis ${TONE[cell.beside.tone]}`}
                        >
                          {cell.beside.text}
                          {/* Whether a change is good or bad is not said by its color alone. */}
                          {cell.beside.tone === "plain" ? null : (
                            <span className="sr-only"> {shared(`tone.${cell.beside.tone}`)}</span>
                          )}
                        </span>
                      ) : null}
                    </span>
                    {cell.line ? (
                      <span
                        data-tone={cell.line.tone}
                        className={`numeric min-w-0 break-words text-caption ${TONE[cell.line.tone]}`}
                      >
                        {cell.line.text}
                      </span>
                    ) : null}
                  </div>
                  {cell.drawing}
                </div>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

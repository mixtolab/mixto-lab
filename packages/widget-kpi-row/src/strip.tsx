/**
 * The row as a compact strip (ADR 0311): equal cells that touch the edges of their card, each with
 * its name, a figure and one line that says how it is going. A cell reads a value, or counts how
 * many things (`members`) or moments (`steps`) reached their goal. The line has a tone only when it
 * says something good or bad.
 */
import { deltaDirection, deltaTone, Glyph } from "@mixto/ui";
import type { WidgetData, WidgetResult } from "@mixto/widgets";
import { notCompared } from "@mixto/widgets-kit/comparison-note";
import { PICK_TARGET, type PointSelection } from "@mixto/widgets-kit/control";
import { type CountUp, countUp } from "@mixto/widgets-kit/entrance";
import { Figure } from "@mixto/widgets-kit/figure";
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
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { type CountOptions, DEFAULT_INDICATOR, type RowOptions } from "./options";

type Tone = "good" | "bad" | "plain";
interface Line {
  readonly text: string;
  readonly tone: Tone;
}
interface Cell {
  readonly id: string;
  readonly name: ReactNode;
  readonly icon: CountOptions["icon"];
  readonly figure: string;
  readonly count?: CountUp | undefined;
  /** What the figure is part of («of 12»). */
  readonly of?: string | undefined;
  readonly line: Line | null;
}

const TONE: Readonly<Record<Tone, string>> = {
  good: "text-trend-up",
  bad: "text-trend-down",
  plain: "text-muted-foreground",
};

/** Names listed one by one in a line; with more, it says how many. */
const MAX_LISTED = 3;
const DAY_MS = 86_400_000;

/** One cell per column while they fit; Tailwind has to see each name whole. */
const COLUMNS: Readonly<Record<number, string>> = {
  1: "",
  2: "@cell-md:grid-cols-2",
  3: "@cell-md:grid-cols-3",
  4: "@cell-md:grid-cols-2 @cell-lg:grid-cols-4",
  5: "@cell-md:grid-cols-2 @cell-lg:grid-cols-5",
  6: "@cell-md:grid-cols-3 @cell-lg:grid-cols-6",
  7: "@cell-md:grid-cols-2 @cell-lg:grid-cols-4",
  8: "@cell-md:grid-cols-2 @cell-lg:grid-cols-4",
};

export function Strip({
  given,
  chosen,
  write,
  selection,
}: {
  given: WidgetData;
  chosen: RowOptions;
  write: Writers;
  selection: PointSelection | null;
}) {
  const t = useTranslations("widgets.kpiRow");
  const s = useTranslations("widgets.kpiRow.strip");
  const shared = useTranslations("widgets.shared");
  const main = given.main;
  const whole = write.of({ name: "", type: "integer", role: null });

  /** «+16.2% on the 12 weeks before»: against what, in the words of whoever looks. */
  const against = (change: string): string => {
    const comparison = main.comparison;
    const periods = comparison && !("failed" in comparison) ? comparison.periods : null;
    if (!comparison || "failed" in comparison || !periods) return change;
    const other = periods.comparison;
    const versusDates = (range: { readonly from: string; readonly to: string }) => {
      const day = write.of({ name: "from", type: "date", role: null });
      return s("versusDates", { change, from: day(range.from), to: day(range.to) });
    };
    // Up to the same day (ADR 0312), the other period is not whole: its dates say which part.
    if (periods.samePoint === true && other) return versusDates(other);
    if (comparison.against.kind === "previous_year") return s("yearBefore", { change });
    if (comparison.against.kind === "previous_period") {
      const { from, to } = periods.current;
      const days = Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;
      return days % 7 === 0
        ? s("weeksBefore", { change, count: days / 7 })
        : s("daysBefore", { change, count: days });
    }
    return other ? versusDates(other) : change;
  };

  const seen = new Map<string, number>();
  const cells: Cell[] = (main.slots.values ?? []).map((name, position) => {
    const times = (seen.get(name) ?? 0) + 1;
    seen.set(name, times);
    const own = chosen.indicators[position] ?? DEFAULT_INDICATOR;
    const at = slotIndex(main, "values", position);
    const column = main.columns[at];
    const value = main.rows[0]?.[at];
    const form = oneForm({ ...own, abbreviate: chosen.abbreviate }, [value]);
    const writeValue = write.value(column, form);
    const title = own.label || columnLabel(column, name);

    const line = (): Line | null => {
      const gapAt = own.gap === null ? -1 : slotIndex(main, "gap", own.gap);
      const gap = toNumber(main.rows[0]?.[gapAt]);
      if (gap !== null) {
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
      }
      if (!chosen.showChange) return null;
      const measureAt = slotIndex(main, "against", position);
      const previous = measureAt < 0 ? comparedValue(main, 0, name) : main.rows[0]?.[measureAt];
      if (previous === undefined) {
        return comparisonFailed(main) ? { text: notCompared(main, shared), tone: "plain" } : null;
      }
      const baseColumn = measureAt < 0 ? column : main.columns[measureAt];
      const delta = write.change(column, form, value, previous, baseColumn);
      if (delta.change === null) return { text: shared("delta.missing"), tone: "plain" };
      const change = delta.points ? shared("points", { value: delta.text }) : delta.text;
      const pending = measureAt < 0 && !chosen.judgeOpenPeriod && comparisonPending(main);
      const judged = deltaTone(
        deltaDirection(delta.change, null),
        pending ? "neither" : own.goodWhen,
      );
      return {
        text:
          measureAt < 0
            ? against(change)
            : s("versus", { change, value: write.value(baseColumn, form)(previous) }),
        tone: judged === "success" ? "good" : judged === "danger" ? "bad" : "plain",
      };
    };

    return {
      id: `${name}:${times}`,
      name: selection ? (
        <button
          type="button"
          aria-pressed={selection.isChosen(name)}
          onClick={() => selection.pick(0, name)}
          className={PICK_TARGET}
        >
          {title}
        </button>
      ) : (
        title
      ),
      icon: own.icon,
      figure: writeValue(value),
      count: countUp(value, writeValue),
      line: line(),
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
    <div className="@container min-w-0 in-data-mx-cell:-m-card">
      {/* The lines between cells are the gaps of the grid: they hold however the cells break. */}
      <dl
        className={`m-0 grid grid-cols-1 gap-(--mx-border-thin) overflow-hidden rounded-theme-large bg-border ${COLUMNS[cells.length] ?? ""}`}
      >
        {cells.map((cell) => (
          <div
            key={cell.id}
            data-strip={cell.id}
            className="relative flex min-w-0 flex-col gap-1.5 bg-card px-card py-2.75"
          >
            <dt className="flex min-w-0 items-center gap-1.5 text-support text-muted-foreground">
              {cell.icon ? <Glyph name={cell.icon} className="size-3.5" /> : null}
              <span className="min-w-0 break-words">{cell.name}</span>
            </dt>
            <dd data-enter="column" className="m-0 flex flex-col gap-1.5">
              <span className="flex flex-wrap items-baseline gap-x-1.5">
                <Figure text={cell.figure} count={cell.count} size="text-title" wholeUnit />
                {cell.of ? (
                  <span className="numeric text-body text-muted-foreground">{cell.of}</span>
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
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

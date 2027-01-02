import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { CellAside, CellBeside, useCellTitle } from "@mixto/widgets-kit/cell-head";
import { WidgetChart } from "@mixto/widgets-kit/chart";
import { type ColumnGroup, canTotal, stackColumn } from "@mixto/widgets-kit/columns";
import { comparedNames, periodName } from "@mixto/widgets-kit/compared-name";
import { ComparisonNote } from "@mixto/widgets-kit/comparison-note";
import { pointSelection } from "@mixto/widgets-kit/control";
import { companionsOf, type Measure, measureOf } from "@mixto/widgets-kit/figures";
import { type ColumnLevel, calendarGroups, pickRows } from "@mixto/widgets-kit/gathered";
import { Headline, MeasurePicker, partialText } from "@mixto/widgets-kit/headline";
import { ChartLegend } from "@mixto/widgets-kit/legend";
import { ACCENT_TEXT } from "@mixto/widgets-kit/look";
import { columnsIn, contrastIn, namesIn, spanIn } from "@mixto/widgets-kit/named-columns";
import {
  comparisonFailed,
  comparisonPending,
  writers as makeWriters,
} from "@mixto/widgets-kit/numbers";
import {
  aroundOf,
  EDGE_TO_EDGE,
  FIGURE_TONES,
  PLOT_NOTE as NOTE,
  PlotRuler,
  padsOf,
  usePlotRoom,
} from "@mixto/widgets-kit/plot-columns";
import {
  isRoomy,
  type SeriesPlan,
  seriesFields,
  seriesOption,
  seriesPick,
} from "@mixto/widgets-kit/series";
import { wholeFigure, wholesTogether } from "@mixto/widgets-kit/wholes";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { Met } from "./met";
import {
  type BarContrast,
  barPlan,
  chosenIn,
  contrastsIn,
  metOf,
  partsIn,
  seenIn,
  sortedBy,
  sumOf,
  withoutRest,
} from "./model";
import { readOptions } from "./options";
import { Parts } from "./parts";
import { columnsThatFit, Rows } from "./rows";
import { rowColumns, type Sayer, sayParts, sayRows } from "./said";
import { axisPlan, columnsFor, Upright, type UprightAsked, type UprightTexts } from "./upright";

const ACTION =
  "cursor-pointer whitespace-nowrap rounded-theme-small px-1.5 py-0.5 text-caption font-emphasis text-primary hover:bg-muted max-md:min-h-touch";
const LEVELS: readonly ColumnLevel[] = ["row", "week", "month"];

/** A goal is reached and a limit is not passed; a period is only more or less than another. */
const metText = (kind: BarContrast["kind"], goesDown: boolean) => {
  const set = kind === "goal" || kind === "limit";
  if (goesDown) return set ? "metUnder" : "notMore";
  return set ? "metOver" : "notLess";
};

/**
 * Bars (ADR 0192). Since version 3 (ADR 0336) each one says its figure in its own column, and what
 * it has over what it is measured against, or lacks to get there, is what is painted. Names that do
 * not fit under a bar go in a table, one per row. If whoever builds the page prefers it, or nothing
 * else fits, they go on an axis with the legend on top, as always.
 *
 * States are drawn by the viewer; colors and mark style, by the layer with the theme; numbers, by
 * the format function (ADR 0194).
 */
export default function BarChart({
  data,
  format,
  options,
  locale,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.barChart");
  const f = useTranslations("widgets.figures");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const given = data?.main;
  const write = useMemo(() => makeWriters(format), [format]);
  const { environment } = format;
  const box = useRef<HTMLDivElement>(null);
  const room = usePlotRoom(box);

  const title = useCellTitle();
  const [measure, setMeasure] = useState(0);
  const [against, setAgainst] = useState<string | null>(null);
  /** The series someone told apart; `undefined`, nobody did: that of the page. */
  const [telling, setTelling] = useState<string | null | undefined>(undefined);
  const [picked, setPicked] = useState<ColumnGroup | null>(null);
  /** The column of several rows someone opened, by its place among those of its level. */
  const [opened, setOpened] = useState<{ level: ColumnLevel; at: number } | null>(null);
  const [moved, setMoved] = useState<number | null>(null);

  const named = useMemo(
    () => (name: string, agg: string | undefined) =>
      shared("seriesCalculation", { name, agg: agg ?? "" }),
    [shared],
  );
  const restName = chosen.restName === "" ? shared("others") : chosen.restName;
  const columns = chosen.figures !== "axis";

  /** The rows that are looked at: without the others if they are not wanted, and in their order. */
  const main = useMemo(() => {
    if (!given) return null;
    const kept = chosen.rest === "hidden" ? withoutRest(given) : given;
    const parts = partsIn(kept, chosen);
    const [first] = seenIn(parts, chosen, measure, write.comparable).shown;
    const told = parts.find(({ key }) => key === telling);
    const by = told ?? (chosen.order === "given" ? null : first);
    const dated = measureOf(kept, "axis", 0).column?.type;
    // Dates go in their order: any other one would hide what happened between them.
    if (!by || dated === "date" || dated === "datetime" || (told && !columns)) return kept;
    return pickRows(kept, sortedBy(kept, by.own.values, chosen.order !== "lowest"));
  }, [given, chosen, measure, telling, columns, write]);

  const openings = useMemo(
    () =>
      main && opened
        ? calendarGroups(measureOf(main, "axis", 0).values, opened.level, environment.weekStart)
        : null,
    [main, opened, environment.weekStart],
  );
  const inside = openings?.[opened?.at ?? -1] ?? null;
  const view = useMemo(
    () =>
      main && inside
        ? pickRows(
            main,
            main.rows.flatMap((_, row) => (inside.from <= row && row <= inside.to ? [row] : [])),
          )
        : main,
    [main, inside],
  );

  const read = useMemo(() => {
    if (!view) return null;
    const parts = partsIn(view, chosen, named);
    const seen = seenIn(parts, chosen, measure, write.comparable);
    const highlighted = seen.shown.find(({ part }) => chosen.highlighted[part.position]);
    const told =
      seen.together === "one"
        ? null
        : telling === undefined
          ? (highlighted ?? null)
          : (seen.shown.find(({ key }) => key === telling) ?? null);
    const [first] = seen.shown;
    const together = seen.shown.map(({ own }) => own.column);
    const own =
      seen.together === "one"
        ? first && { name: first.part.name, measure: first.own }
        : seen.together === "stack"
          ? told
            ? { name: told.part.name, measure: told.own }
            : write.comparable(...together)
              ? {
                  name: f("sum"),
                  measure: {
                    column: stackColumn(together),
                    values: sumOf(seen.shown.map((one) => one.own.values)),
                  } satisfies Measure,
                }
              : null
          : null;
    const names = {
      period: chosen.showCompared
        ? periodName(view, chosen.showPeriods, write, f, chosen.words.compared)
        : null,
      color: chosen.comparedColor,
      reference: t("reference"),
    };
    const { references } = chosen.marks;
    const about =
      seen.together === "stack" && !told ? seen.shown : told ? [told] : first ? [first] : [];
    const quiet = seen.together === "one" || (seen.together === "stack" && !told) ? seen.quiet : [];
    const levels =
      seen.together === "one" || (seen.together === "stack" && !told) ? references : [];
    const contrasts = own
      ? contrastsIn(view, about, own.measure, quiet, levels, write.comparable, names, moved)
      : [];
    /** What each of several goes against: what follows it in the list, or the other period. */
    const beside = new Map(
      seen.shown.flatMap((one) => {
        const near = companionsOf(
          parts.map(({ part }) => part),
          one.part,
        ).flatMap(({ position }) => seen.quiet.filter(({ part }) => part.position === position));
        const all = contrastsIn(view, [one], one.own, near, [], write.comparable, names);
        const [what] = [...all.filter(({ kind }) => kind === "goal"), ...all];
        return what ? [[one.key, what] as const] : [];
      }),
    );
    return {
      parts,
      seen,
      told,
      about,
      own: own ?? null,
      contrasts,
      contrast: chosenIn(contrasts, against, levels),
      beside,
      keys: measureOf(view, "axis", 0),
      period: names.period,
      names,
    };
  }, [view, chosen, named, measure, telling, against, moved, write, f, t]);

  // While dates are missing it is not said whether a change is good (ADR 0264).
  const pending = !!main && comparisonPending(main) && read?.contrast?.key === "comparison";
  const goodWhen = pending && !chosen.judgeOpenPeriod ? "neither" : chosen.goodWhen;
  const type = read?.keys.column?.type;
  const dated = type === "date" || type === "datetime";

  const texts = useMemo(
    (): UprightTexts => ({
      figures: {
        difference: chosen.words.difference || f("difference"),
        called: chosen.words.difference,
        versus: (name) => shared("versus", { value: name }),
        inPoints: (name) => f("inPoints", { name }),
        choose: (name) => t("goAgainst", { name }),
        thousands: (unit) => (unit === undefined ? f("thousands") : f("thousandsOf", { unit })),
        inPercent: f("inPercent"),
      },
      total: f("sum"),
      share: f("share"),
      over: (goal) => t(goal ? "spare" : "over"),
      under: (goal) => t(goal ? "short" : "under"),
      open: t("notOver"),
      label: f("figures", {
        series: read?.seen.shown.map(({ part }) => part.name).join(", ") ?? "",
      }),
      chart: t("label", { series: read?.seen.shown.map(({ part }) => part.name).join(", ") ?? "" }),
      pick: (full) => t("pick", { name: full }),
      tell: (name) => t("tell", { name }),
    }),
    [f, t, shared, read, chosen],
  );

  const asked = useMemo((): UprightAsked | null => {
    if (!view || !read || !room || !columns || chosen.horizontal || type === "datetime")
      return null;
    const from = chosen.columnsBy === "auto" ? 0 : LEVELS.indexOf(chosen.columnsBy);
    const tried = columnsIn(view, read.keys, restName, room, environment, write).filter(
      // What is inside a column that was opened goes as it fits.
      ({ level }) => opened !== null || LEVELS.indexOf(level) >= from,
    );
    return {
      view,
      keys: read.keys,
      seen: read.seen,
      told: read.told,
      own: read.own,
      contrasts: read.contrasts,
      contrast: read.contrast,
      beside: read.beside,
      tried,
      chosen,
      goodWhen,
      restName,
      onContrast: setAgainst,
      onTell: (key) => {
        setTelling(key);
        // The names change place: what was chosen is no longer where it was.
        setPicked(null);
      },
    };
  }, [view, read, room, columns, chosen, type, environment, write, goodWhen, restName, opened]);
  const figures = useMemo(
    () => (asked && room ? columnsFor(asked, room, write, environment, texts) : null),
    [asked, room, write, environment, texts],
  );

  const selection = pointSelection(interactions);
  if (!data || !main || !view || !read) return null;
  const { seen, told, about, own, contrast, contrasts, keys, parts, period } = read;
  if (parts.length === 0) {
    return <p className="m-0 text-body text-muted-foreground">{t("empty")}</p>;
  }

  const note =
    chosen.note === "" ? null : (
      <CellAside>
        <span className="text-caption text-muted-foreground">{chosen.note}</span>
      </CellAside>
    );
  /** What each row is called, whole, and what some of them are together. */
  const names = namesIn(view, keys, restName, write, environment);
  const when: Sayer["when"] = (range, of) => {
    const all = { from: 0, to: keys.values.length - 1 };
    const { from, to } = range ?? all;
    const span = spanIn(keys, { from, to }, write, environment);
    if (span !== null) return span;
    // «Total, total» says nothing.
    if (range === null) {
      if (seen.together === "stack" && !told) return "";
      return f(of && !canTotal(of) ? "overall" : "total");
    }
    return from === to ? (names[from] ?? "") : t("several", { count: to - from + 1 });
  };
  const rowsAgainst: Sayer["against"] = (contrast, range) =>
    contrastIn(contrast, range, { main: view, axis: keys, write, writtenIn: environment, t: f });
  const whole: Sayer["whole"] = (about, contrast) =>
    wholesTogether(
      about.map(({ part }) =>
        // What several of them are compared with is the other period, each with its own.
        wholeFigure({ main: view, wholes: data.wholes }, "whole", part, contrast),
      ),
    );
  const sayer: Sayer = {
    chosen,
    goodWhen,
    write,
    shared,
    when,
    against: rowsAgainst,
    dated,
    whole,
  };
  // The level of all of them says how many reach it, and not how much is over it.
  const summed =
    contrast?.kind === "limit"
      ? (contrasts.find(({ kind }) => kind !== "limit") ?? contrast)
      : contrast;
  const groups = figures?.groups ?? view.rows.map((_, at): ColumnGroup => ({ from: at, to: at }));
  const range = picked && picked.to < view.rows.length ? picked : null;
  const summary = own && sayRows(own.name, own.measure, about, summed, range, sayer);
  // What is not added up, like a rate of each name, says how many get to what they go against.
  const rates = !!own && !dated && !canTotal(own.measure.column);
  const counts = chosen.headline === "met" || (chosen.headline !== "none" && (rates || !summary));
  const reached =
    counts && own && contrast
      ? metOf(
          own.measure,
          contrast,
          groups.filter(({ from, to }) => !range || (range.from <= from && to <= range.to)),
          chosen.lastIsOpen && (!range || range.to === view.rows.length - 1),
          chosen.goodWhen === "down",
        )
      : null;
  // Of a single column it is said how much it was, and not that one of one got there.
  const met = reached && reached.count > 1 ? reached : null;
  const pairing = seen.together === "pair" && !told;
  const [one, other] = seen.shown;
  const headline =
    chosen.headline === "none" || met
      ? null
      : own
        ? summary
        : pairing && one && other
          ? sayRows(
              one.part.name,
              one.own,
              [one],
              {
                key: other.key,
                name: other.part.name,
                lead: other.part.name,
                position: other.part.position,
                ...other.own,
                kind: "peer",
              },
              range,
              { ...sayer, goodWhen: "neither" },
            )
          : told
            ? sayRows(
                told.part.name,
                told.own,
                [told],
                read.beside.get(told.key) ?? null,
                range,
                sayer,
              )
            : null;
  const partial = partialText([headline], f);

  const clear = range ? (
    <button type="button" className={ACTION} onClick={() => setPicked(null)}>
      {t("clear")}
    </button>
  ) : null;
  const places = LEVELS.indexOf(figures?.level ?? "row");
  const column =
    range && places > 0
      ? groups.findIndex(({ from, to }) => from === range.from && to === range.to)
      : -1;
  const open = (at: number) => {
    if (!figures || figures.level === "row") return;
    setOpened({ level: figures.level, at });
    setPicked(null);
  };
  const actions = (
    <span className="flex items-center gap-1">
      {column >= 0 && opened === null ? (
        <button type="button" className={ACTION} onClick={() => open(column)}>
          {t("open", { name: figures?.heads[column]?.full ?? "" })}
        </button>
      ) : null}
      {clear}
    </span>
  );
  const pick = (rows: WidgetResult, plan: SeriesPlan) =>
    seriesPick(selection, seriesFields(rows, plan));
  const turn = (by: number) => {
    setPicked(null);
    setOpened((before) => before && { ...before, at: before.at + by });
  };
  const steps =
    opened && openings ? (
      <CellAside>
        <span className="flex items-center gap-1">
          <button
            type="button"
            className={ACTION}
            aria-label={t("before")}
            disabled={opened.at === 0}
            onClick={() => turn(-1)}
          >
            ‹
          </button>
          <button
            type="button"
            className={ACTION}
            aria-label={t("after")}
            disabled={opened.at >= openings.length - 1}
            onClick={() => turn(1)}
          >
            ›
          </button>
          <button
            type="button"
            className={ACTION}
            onClick={() => {
              setPicked(null);
              setOpened(null);
            }}
          >
            {t("back")}
          </button>
        </span>
      </CellAside>
    ) : null;

  const picks =
    chosen.measures === "single" && !chosen.stacked && seen.solid.length > 1
      ? seen.solid.map((part, place) => {
          const alone = seenIn(parts, chosen, place, write.comparable);
          const all = contrastsIn(
            view,
            [part],
            part.own,
            alone.quiet,
            [],
            write.comparable,
            read.names,
          );
          const what = all.find(({ key }) => key === summed?.key) ?? null;
          return {
            key: part.key,
            name: part.part.name,
            summary: sayRows(part.part.name, part.own, [part], what, range, sayer),
          };
        })
      : [];
  const said =
    seen.together === "stack" && own && chosen.showParts
      ? sayParts(
          view,
          seen.shown,
          (part) => {
            const [first] = contrastsIn(
              view,
              [part],
              part.own,
              [],
              [],
              write.comparable,
              read.names,
            );
            return first ?? null;
          },
          range,
          sayer,
        )
      : [];

  const lying =
    columns && !figures && room && (chosen.horizontal || !dated) && view.rows.length > 0;
  /** Somebody said how far the drawing goes from the edges of the card. */
  const roomy = isRoomy(chosen.margins);
  // The room is that of the whole cell, also when what fits in it is an axis: measured without its
  // edges, the figures would never have them to fit in.
  const edges = columns || picks.length > 0 || roomy;
  // Over its figures each series has its name in its row, and those of a total have a single one.
  const unnamed = figures ? seen.together === "stack" && own !== null : !lying;
  const head = (
    <div className={`flex min-w-0 flex-col gap-1 pb-3 empty:hidden ${edges ? "px-card" : ""}`}>
      {met && contrast ? (
        <CellBeside>
          <Met
            title={title}
            name={own?.name ?? ""}
            when={range || dated ? when(range) : ""}
            met={met}
            said={t(metText(contrast.kind, chosen.goodWhen === "down"), { name: contrast.name })}
          >
            {actions}
          </Met>
        </CellBeside>
      ) : headline ? (
        <CellBeside>
          <Headline summary={headline} title={title} t={f} shared={shared}>
            {actions}
          </Headline>
        </CellBeside>
      ) : range ? (
        actions
      ) : null}
      {said.length > 0 && columns ? (
        <Parts
          parts={said}
          label={t("parts")}
          chosen={told?.key ?? null}
          onChoose={(key) => setTelling(key)}
        />
      ) : null}
      {unnamed && chosen.showLegend && seen.shown.length > 1 && (!columns || said.length === 0) ? (
        <ChartLegend
          names={seen.shown.map(({ part }) => part.name)}
          colors={seen.shown.map(({ part }) => part.color)}
        />
      ) : null}
      {partial === null ? null : <p className={NOTE}>{partial}</p>}
      {comparisonFailed(main) ||
      // The figure already says what it is against, by its dates.
      (!figures && !lying && chosen.showCompared && !headline?.base?.dated) ? (
        <ComparisonNote result={main} write={write} t={shared} showPeriods={chosen.showPeriods} />
      ) : pending ? (
        <p className={NOTE}>{f("open")}</p>
      ) : null}
      {chosen.rest === "hidden" && given?.restRow !== null ? (
        <p className={NOTE}>{t("restHidden", { name: restName })}</p>
      ) : null}
    </div>
  );

  let body: ReactNode = null;
  if (figures && asked && room) {
    const limited = contrast?.key === "reference:0" && chosen.limitMoves;
    body = (
      <Upright
        asked={asked}
        figures={figures}
        plan={barPlan(view, chosen, named)}
        room={room}
        picked={range}
        onPick={setPicked}
        onOpen={opened === null ? open : undefined}
        onMove={limited ? setMoved : undefined}
        onSelect={pick}
        format={format}
        locale={locale}
        write={write}
        t={f}
        shared={shared}
        texts={texts}
      />
    );
  } else if (lying && room) {
    const all = rowColumns(view, seen, told, own, contrasts, sayer, {
      share: f("share"),
      called: chosen.words.difference,
      versus: (name) => shared("versus", { value: name }),
    });
    const { left, right } = aroundOf(room, chosen.margins);
    const width = room.width - (left ?? 0) - (right ?? 0);
    const fit = columnsThatFit(all, view.rows.length, { ...room, width });
    const lead = told ?? one;
    const onRow = pick(view, barPlan(view, chosen, named));
    body = (
      <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${padsOf(chosen.margins)}`}>
        <Rows
          view={view}
          names={names}
          columns={all.slice(0, fit)}
          tint={ACCENT_TEXT[lead?.accent ?? "chart1"]}
          strong={chosen.fill === "full"}
          signs={
            chosen.bySign
              ? chosen.goodWhen === "down"
                ? { over: FIGURE_TONES.down, under: FIGURE_TONES.up }
                : { over: FIGURE_TONES.up, under: FIGURE_TONES.down }
              : null
          }
          reach={Math.max(Math.abs(chosen.axes.minimum ?? 0), Math.abs(chosen.axes.maximum ?? 0))}
          rest={chosen.rest}
          most={chosen.rows}
          named={chosen.axes.showCategories}
          ruled={chosen.axes.gridLines}
          chosen={range}
          onChoose={(row) => {
            setPicked(range?.from === row ? null : { from: row, to: row });
            onRow?.({ row, series: null });
          }}
          texts={{
            caption: texts.label,
            head: chosen.axes.categoryTitle || keys.column?.label || t("name"),
            sortBy: (name) => t("sortBy", { name }),
            others: (count) => t("othersCount", { count }),
            all: t("seeAll"),
            fewer: t("seeFewer"),
          }}
        />
        {range && fit < all.length ? (
          <dl className="m-0 flex min-w-0 flex-wrap gap-x-4 gap-y-1 px-card py-2 text-caption">
            {all.slice(fit).map((column) => (
              <div key={column.key} className="flex gap-1.5">
                <dt className="text-muted-foreground">{column.name}</dt>
                <dd className="numeric m-0">{column.text(range.from)}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
    );
  } else if ((!columns && !roomy) || room) {
    const compared = chosen.showCompared
      ? comparedNames(view, chosen.showPeriods, write, shared, chosen.words.compared)
      : null;
    const plan = axisPlan(
      { ...read, chosen, goodWhen, restName },
      view.rows.length,
      barPlan(view, chosen, named),
      period ? compared : null,
    );
    const margins = roomy && room ? aroundOf(room, chosen.margins) : undefined;
    const label = t("label", { series: parts.map(({ part }) => part.name).join(", ") });
    body = (
      <div
        className={`flex min-h-0 min-w-0 flex-1 flex-col ${edges && !roomy ? "px-card pb-card" : ""}`}
      >
        <WidgetChart
          option={seriesOption(view, { ...plan, margins }, environment.currency)}
          // Until task 22 the chart is not chosen with the keyboard, and the name says so.
          label={selection ? shared("pickByPointer", { chart: label }) : label}
          locale={locale}
          format={format}
          onPick={pick(view, plan)}
          low={!chosen.showValueAxis}
        />
      </div>
    );
  }
  return (
    <div
      ref={box}
      className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${edges ? EDGE_TO_EDGE : ""}`}
    >
      <PlotRuler />
      {note}
      {steps}
      {head}
      {body}
      {picks.length > 0 ? (
        <MeasurePicker
          label={t("measures")}
          picks={picks}
          chosen={Math.min(measure, picks.length - 1)}
          onChoose={setMeasure}
          t={f}
          shared={shared}
        />
      ) : null}
    </div>
  );
}

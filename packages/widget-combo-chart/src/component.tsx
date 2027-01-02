import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { CellBeside } from "@mixto/widgets-kit/cell-head";
import { WidgetChart } from "@mixto/widgets-kit/chart";
import type { ValueForm } from "@mixto/widgets-kit/choices";
import { type ColumnGroup, isShaded } from "@mixto/widgets-kit/columns";
import { comparedNames, periodName } from "@mixto/widgets-kit/compared-name";
import { ComparisonNote } from "@mixto/widgets-kit/comparison-note";
import { pointSelection } from "@mixto/widgets-kit/control";
import {
  type FigureTexts,
  marksOf,
  measureOf,
  projectedOf,
  type ShownLine,
  type StripAsked,
  stripsView,
} from "@mixto/widgets-kit/figures";
import { Headline, partialText } from "@mixto/widgets-kit/headline";
import { ChartLegend, lineSample } from "@mixto/widgets-kit/legend";
import { PART_NAME } from "@mixto/widgets-kit/name";
import { columnsIn, namesIn, spanIn } from "@mixto/widgets-kit/named-columns";
import {
  comparisonFailed,
  comparisonPending,
  writers as makeWriters,
  toNumber,
} from "@mixto/widgets-kit/numbers";
import {
  aroundOf,
  EDGE_TO_EDGE,
  LONG_NAMES,
  PLOT_NOTE as NOTE,
  type PlotChart,
  PlotColumns,
  type PlotRoom,
  PlotRuler,
  type PlotSplit,
  type PlotStrip,
  type StripHeight,
  splitOf,
  usePlotRoom,
} from "@mixto/widgets-kit/plot-columns";
import {
  isRoomy,
  MARGIN_STEPS,
  type MarginsChoice,
  type SeriesPart,
  type SeriesPlan,
  seriesFields,
  seriesOption,
  seriesPick,
} from "@mixto/widgets-kit/series";
import { wholeFigure, wholesTogether } from "@mixto/widgets-kit/wholes";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { readOptions } from "./options";
import {
  contrastIn,
  type DrawnAsked,
  isDated,
  mainBars,
  overPlan,
  partsFor,
  sampleOf,
  stripPlan,
} from "./plan";
import { type CardMeasure, ComboCard, type Sayer, sayMain, sayRelation, Together } from "./said";
import { relationOf } from "./together";

/** Between what a scale writes and the edge of the card. */
const SCALE_AIR = 12;
/** With the names under them, the lines keep the height they were given. */
const TALLER = { small: "medium", medium: "large", large: "large" } as const;

const each = (main: WidgetResult): readonly ColumnGroup[] =>
  main.rows.map((_, at) => ({ from: at, to: at }));

/** The names of what is drawn, each one with its sample. */
const Names = ({ parts }: { parts: readonly SeriesPart[] }) => (
  <ul className="m-0 flex min-w-0 list-none flex-wrap gap-x-3 gap-y-1 p-0">
    {parts.map((part) => (
      <li key={`${part.slot}:${part.position}`} className="flex min-w-0 items-center gap-2">
        <span aria-hidden="true" className={sampleOf(part)} />
        <span className={PART_NAME}>{part.name}</span>
      </li>
    ))}
  </ul>
);

/**
 * Bars and lines, two measures of the same things (ADR 0192). Since version 4 (ADR 0361) each one
 * goes in a drawing of its own with the same columns, and its figures over it: one is never read
 * with the scale of the other. Over them it is said how much there is of each and what they have to
 * do with each other. If whoever builds the page prefers it, the lines go over the bars, or both are
 * read on their axes.
 *
 * States are drawn by the viewer; colors, the dotting of the projection and mark style, by the layer
 * with the theme; numbers, by the format function (ADR 0194).
 */
export default function ComboChart({
  data,
  format,
  options,
  locale,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.comboChart");
  const f = useTranslations("widgets.figures");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const main = data?.main;
  const write = useMemo(() => makeWriters(format), [format]);
  const { environment } = format;
  const box = useRef<HTMLDivElement>(null);
  const room = usePlotRoom(box);
  const [marked, setMarked] = useState(false);
  const restName = shared("others");

  const read = useMemo(() => {
    if (!main) return null;
    const parts = partsFor(main, chosen, (name, agg) => shared("seriesCalculation", { name, agg }));
    const dated = isDated(main);
    const period = chosen.showCompared
      ? periodName(main, chosen.showPeriods, write, f, chosen.words.compared)
      : null;
    const bars = mainBars(main, parts.bars, chosen, period, write.comparable);
    const [first] = parts.lines;
    const line = first && {
      part: first,
      own: measureOf(main, first.slot, first.position),
      contrast: contrastIn(main, first, period),
    };
    const keys = measureOf(main, "axis", 0);
    const relation =
      bars && line && chosen.sayTogether
        ? relationOf({
            keys: keys.values,
            dated,
            bars: bars.own.values,
            line: line.own.values,
            rest: main.restRow,
          })
        : null;
    // The bar that is looked at goes in full color: the last date or, over names, the one that is
    // said to be the highest of the line.
    const full = dated
      ? main.rows.length === 0
        ? []
        : [main.rows.length - 1]
      : relation?.kind === "highest"
        ? relation.rows
        : [];
    const asked: DrawnAsked = {
      main,
      parts,
      chosen,
      full,
      restName,
      compared: chosen.showCompared
        ? comparedNames(main, chosen.showPeriods, write, shared, chosen.words.compared)
        : null,
    };
    return { parts, dated, period, bars, line: line ?? null, keys, relation, asked };
  }, [main, chosen, write, f, shared, restName]);

  const texts = useMemo(
    (): FigureTexts => ({
      difference: chosen.words.difference || f("difference"),
      called: chosen.words.difference,
      versus: (name) => shared("versus", { value: name }),
      inPoints: (name) => f("inPoints", { name }),
      choose: (name) => name,
      thousands: (unit) => (unit === undefined ? f("thousands") : f("thousandsOf", { unit })),
      inPercent: f("inPercent"),
    }),
    [f, shared, chosen],
  );

  const apart = chosen.layout === "apart";
  const inTable = chosen.figures !== "axis";
  /** An instant is not a column: how far one is from another is what a time axis says. */
  const instants = read?.keys.column?.type === "datetime";
  const open = !!main && read?.period != null && comparisonPending(main);

  const shown = useMemo(() => {
    if (!main || !read) return null;
    const line = (part: SeriesPart): ShownLine => ({
      ...measureOf(main, part.slot, part.position),
      key: `${part.slot}:${part.position}`,
      name: part.name,
      swatch: sampleOf(part),
      projected: projectedOf(main, part, write.comparable),
    });
    return { bars: read.parts.bars.map(line), lines: read.parts.lines.map(line) };
  }, [main, read, write]);

  /** The marks that are written on each scale, to know how much room they need. */
  const scales = useMemo(
    () =>
      shown && {
        bars: marksOf(shown.bars, chosen.leftForm, chosen.leftAxes, write),
        lines: marksOf(shown.lines, chosen.rightForm, chosen.rightAxes, write),
      },
    [shown, chosen, write],
  );

  /** With the lines over the bars, their scale goes at the right: the columns end before it. */
  const margins = useMemo((): MarginsChoice => {
    if (!room || !scales || apart || chosen.figures !== "both" || chosen.margins.right !== null) {
      return chosen.margins;
    }
    const widest = Math.max(0, ...scales.lines.map(room.widthOf)) + SCALE_AIR;
    return {
      ...chosen.margins,
      right: MARGIN_STEPS.find((step) => room.margins[step] >= widest) ?? "huge",
    };
  }, [room, scales, apart, chosen]);

  /** The figures in columns, if they are asked for and fit. */
  const figures = useMemo(() => {
    if (!main || !read || !shown || !scales || !room || !inTable || instants) return null;
    const tried = columnsIn(main, read.keys, restName, room, environment, write).filter(
      // What moves together is read day by day: days put together would say something else.
      ({ level }) => level === "row",
    );
    const strip = (which: "bars" | "lines"): StripAsked => {
      const lines = shown[which];
      const [part, another] = read.parts[which];
      const contrast = part && !another ? contrastIn(main, part, read.period) : null;
      const good = which === "bars" ? chosen.barsGoodWhen : chosen.linesGoodWhen;
      return {
        lines,
        contrasts: contrast ? [contrast] : [],
        chosen: contrast,
        choose: () => {},
        differences: chosen.differences,
        showValues: true,
        changeDecimals: chosen.changeDecimals,
        goodWhen: open && !chosen.judgeOpenPeriod ? "neither" : good,
        form: which === "bars" ? chosen.leftForm : chosen.rightForm,
      };
    };
    const beside =
      chosen.figures === "both" ? [...scales.bars, ...(apart ? scales.lines : [])] : [];
    const table = {
      keys: read.keys.values,
      axis: read.keys.column,
      columnDays: "auto" as const,
      columns: tried,
      margins,
    };
    const asked = [strip("lines"), strip("bars")];
    const view = stripsView(table, asked, room, write, environment, texts, beside);
    if (!view) return null;
    const [lines, bars] = view.strips.map(({ above, below }) => [...above, ...below]);
    return { ...view, rows: { lines: lines ?? [], bars: bars ?? [] } };
  }, [
    main,
    read,
    shown,
    scales,
    room,
    inTable,
    instants,
    restName,
    environment,
    write,
    chosen,
    open,
    margins,
    apart,
    texts,
  ]);

  const roomy = isRoomy(chosen.margins);
  /** Up to the edges of the card, where its columns end. */
  const edges = apart || inTable || roomy;
  const drawn = useMemo(() => {
    if (!main || !read) return null;
    // Neither the margins nor whether the figures fit are known until the box is measured.
    if (edges && !room) return null;
    const scale = figures === null || chosen.figures === "both";
    if (!apart && !figures) {
      return {
        how: "axes" as const,
        plan: {
          ...overPlan(read.asked),
          margins: roomy && room ? aroundOf(room, chosen.margins) : undefined,
        },
      };
    }
    if (!room || !scales) return null;
    const split: PlotSplit =
      figures?.split ??
      // What a scale writes is never cut to look tidier: it takes what it needs.
      splitOf(room, [...scales.bars, ...scales.lines], chosen.margins, 0, LONG_NAMES);
    const { start, end } = split;
    const { top, bottom } = aroundOf(room, chosen.margins);
    const columns = { start, inset: room.inset, scale, within: true };
    if (!apart) {
      const around = { inset: room.inset, left: null, right: end, top, bottom };
      return {
        how: "over" as const,
        split,
        plan: { ...overPlan(read.asked), columns, margins: around },
      };
    }
    const order =
      chosen.first === "lines" ? (["lines", "bars"] as const) : (["bars", "lines"] as const);
    const strips = order.map((which, at) => {
      const last = at === order.length - 1;
      const plan = stripPlan(read.asked, which);
      const axes = which === "bars" ? chosen.leftAxes : chosen.rightAxes;
      /** What each column is goes under the last one: no table says it. */
      const named = !figures && last && chosen.leftAxes.showCategories;
      // The title of a scale goes over it, in the room the layer keeps.
      const over = scale && axes.valueTitle !== "" ? null : room.margins[scale ? "small" : "tiny"];
      // Bars stand on the line under them; a line and what is written do not touch it.
      const under = which === "lines" || named ? room.margins.small : null;
      const own = {
        inset: room.inset,
        left: null,
        ...(instants ? { start } : {}),
        // The last instant is not cut in half by the edge of the card.
        right: instants && chosen.margins.right === null ? room.margins.small : end,
        top: at === 0 && top !== null ? top : over,
        bottom: last && bottom !== null ? bottom : under,
      };
      const placed: Partial<SeriesPlan> = instants
        ? {
            sameInstants: true,
            axes: {
              ...axes,
              ...(which === "bars" ? { minimum: null, maximum: null } : {}),
              showCategories: named,
              categoryTitle: named ? axes.categoryTitle : "",
            },
          }
        : { columns: { ...columns, categories: named } };
      return { which, categories: named, plan: { ...plan, margins: own, ...placed } };
    });
    return { how: "apart" as const, split, strips };
  }, [main, read, edges, room, figures, chosen, apart, roomy, scales, instants]);

  // With interactions in `select`, a point or a category is chosen with a click (ADR 0205).
  const selection = pointSelection(interactions);
  // Until task 22 the chart is not chosen with the keyboard, and the name says so.
  const chartLabel = (chart: string) => (selection ? shared("pickByPointer", { chart }) : chart);
  if (!data || !main || !read || !shown) return null;
  const { parts, dated, bars, line, keys, relation, period } = read;
  const all = [...parts.bars, ...parts.lines];
  if (all.length === 0) {
    return <p className="m-0 text-body text-muted-foreground">{t("empty")}</p>;
  }

  const names = namesIn(main, keys, restName, write, environment);
  const last = Math.max(0, main.rows.length - 1);
  const span = spanIn(keys, { from: 0, to: last }, write, environment) ?? f("total");
  const whole: Sayer["whole"] = ({ part, contrast }) =>
    wholesTogether(
      (part ? [part] : parts.bars).map((one) => wholeFigure(data, "whole", one, contrast)),
    );
  const sayer: Sayer = { main, dated, chosen, names, span, whole, write, t, shared };
  const wholeName = chosen.leftAxes.valueTitle || f("sum");
  const barsName = bars?.part?.name ?? wholeName;
  const large = (which: "bars" | "lines") =>
    chosen.headline === "both" || chosen.headline === which;
  const said = {
    bars: bars && large("bars") ? sayMain(bars, barsName, "bars", open, sayer) : null,
    lines: line && large("lines") ? sayMain(line, line.part.name, "lines", open, sayer) : null,
  };
  const together =
    relation &&
    sayRelation(relation, {
      bars: barsName,
      line: line?.part.name ?? "",
      several: parts.lines.length > 1 || (parts.bars.length > 1 && bars?.part !== null),
      names,
      t,
    });
  const hasColumns = drawn !== null && drawn.how !== "axes" && !instants;
  const told = marked && hasColumns ? new Set(relation?.rows) : null;

  /** The first row that is only foreseen: from there on the line is dashed. */
  const ahead = shown.lines
    .map(({ projected }) => projected?.findIndex((value) => toNumber(value) !== null) ?? -1)
    .filter((row) => row >= 0);
  const projects = parts.lines.some((part) => part.projection !== null);
  const partial = partialText([said.bars, said.lines], f);
  // Without its row, what it is compared with is said here.
  const saysPeriod = comparisonFailed(main) || (period !== null && !figures);

  const chartOf = (plan: SeriesPlan, label: string, props?: PlotChart, boxed = false) => (
    <WidgetChart
      option={seriesOption(main, plan, environment.currency)}
      label={chartLabel(label)}
      locale={locale}
      format={format}
      onPick={seriesPick(selection, seriesFields(main, plan))}
      onPoint={props?.onPoint}
      pointing={props?.pointing}
      boxed={boxed}
    />
  );
  const listed = (some: readonly SeriesPart[]) => some.map((part) => part.name).join(", ");
  const label = t("label", { series: listed(all) });

  const head = (
    <div
      className={`flex min-w-0 flex-col empty:hidden ${edges ? "px-card" : ""} ${drawn?.how === "axes" ? "gap-2 pb-2" : "gap-1 pb-3"}`}
    >
      {said.bars || said.lines ? (
        <CellBeside>
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-6 gap-y-0.5">
            {said.bars ? (
              <Headline
                summary={said.bars}
                swatch={bars?.part ? sampleOf(bars.part) : undefined}
                t={f}
                shared={shared}
              />
            ) : null}
            {said.lines && line ? (
              <Headline summary={said.lines} swatch={sampleOf(line.part)} t={f} shared={shared} />
            ) : null}
          </div>
        </CellBeside>
      ) : null}
      {together ? (
        <div className="flex min-w-0">
          <Together
            said={together}
            marked={told !== null}
            onMark={hasColumns ? () => setMarked((before) => !before) : null}
            t={t}
          />
        </div>
      ) : null}
      {drawn?.how === "axes" && (inTable || chosen.showLegend) && all.length > 1 ? (
        <ChartLegend names={all.map((part) => part.name)} colors={all.map((part) => part.color)} />
      ) : null}
      {projects ? (
        <p className={NOTE}>
          {ahead.length > 0
            ? t("projectedFrom", { from: names[Math.min(...ahead)] ?? "" })
            : t("projected")}
        </p>
      ) : null}
      {partial === null ? null : <p className={NOTE}>{partial}</p>}
      {saysPeriod ? (
        <ComparisonNote result={main} write={write} t={shared} showPeriods={chosen.showPeriods} />
      ) : open ? (
        <p className={NOTE}>{f("open")}</p>
      ) : null}
    </div>
  );

  const measuresIn = (which: "bars" | "lines", form: ValueForm): readonly CardMeasure[] =>
    shown[which].map((one, at) => {
      const part = parts[which][at];
      return {
        key: one.key,
        name: one.name,
        swatch: one.swatch ?? "",
        own: one,
        projected: one.projected,
        contrast: part ? contrastIn(main, part, period) : null,
        form,
      };
    });
  const { comparedColor, comparedStroke } = chosen.look;
  const card = chosen.showCard
    ? (row: number) => (
        <ComboCard
          row={row}
          names={names}
          dated={dated}
          measures={[
            ...measuresIn("bars", chosen.leftForm),
            ...measuresIn("lines", chosen.rightForm),
          ]}
          bars={bars?.own ?? null}
          line={line?.own ?? null}
          comparedSwatch={lineSample({
            color: comparedColor,
            dashed: comparedStroke === "dashed",
            inColumns: true,
          })}
          write={write}
          t={t}
        />
      )
    : null;

  const inColumns = (room: PlotRoom, split: PlotSplit, strips: readonly PlotStrip[]) => (
    <PlotColumns
      room={room}
      split={split}
      count={main.rows.length}
      groups={figures?.groups ?? each(main)}
      heads={(figures?.heads ?? []).map((head, at) =>
        dated && at === last ? { ...head, now: true } : head,
      )}
      corner={{ title: chosen.leftAxes.categoryTitle, text: figures?.corner ?? null }}
      dated={chosen.leftAxes.showCategories}
      ruled={figures !== null && chosen.leftAxes.gridLines}
      strips={strips}
      shaded={(row) => isShaded(chosen.shade, keys.values[row])}
      marked={told ? (row) => told.has(row) : undefined}
      card={card}
    />
  );

  let body: ReactNode = null;
  if (drawn?.how === "axes") {
    body = (
      <div
        className={`flex min-h-0 min-w-0 flex-1 flex-col ${edges && !roomy ? "px-card pb-card" : ""}`}
      >
        {chartOf(drawn.plan, label)}
      </div>
    );
  } else if (drawn?.how === "over" && figures && room) {
    body = inColumns(room, drawn.split, [
      {
        key: "both",
        label: f("figures", { series: listed(all) }),
        above: [...figures.rows.lines, ...figures.rows.bars],
        below: [],
        chart: (props) => chartOf(drawn.plan, label, props),
      },
    ]);
  } else if (drawn?.how === "apart" && room) {
    const heightOf = (which: "bars" | "lines", categories: boolean): StripHeight | undefined => {
      if (which === "bars") return undefined;
      return categories ? TALLER[chosen.lineHeight] : chosen.lineHeight;
    };
    const strips = drawn.strips.map(({ which, plan, categories }): PlotStrip => {
      const own = parts[which];
      return {
        key: which,
        label: f("figures", { series: listed(own) }),
        above: figures?.rows[which] ?? [],
        below: [],
        title: figures ? undefined : inTable || chosen.showLegend ? <Names parts={own} /> : null,
        height: heightOf(which, categories),
        chart: (props) =>
          chartOf(
            plan,
            t(which === "bars" ? "bars" : "lines", { series: listed(own) }),
            props,
            true,
          ),
      };
    });
    body = instants ? (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {drawn.strips.map(({ which, plan }) => (
          <div key={which} className="flex min-h-0 min-w-0 flex-1 flex-col pt-2">
            <div className="px-card">
              {inTable || chosen.showLegend ? <Names parts={parts[which]} /> : null}
            </div>
            {chartOf(plan, t(which, { series: listed(parts[which]) }))}
          </div>
        ))}
      </div>
    ) : (
      inColumns(room, drawn.split, strips)
    );
  }
  return (
    <div
      ref={box}
      className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${edges ? EDGE_TO_EDGE : ""}`}
    >
      <PlotRuler />
      {head}
      {body}
    </div>
  );
}

import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { CellBeside, useCellTitle } from "@mixto/widgets-kit/cell-head";
import { WidgetChart } from "@mixto/widgets-kit/chart";
import { ACCENTS } from "@mixto/widgets-kit/choices";
import { dayByDay, isShaded } from "@mixto/widgets-kit/columns";
import { comparedNames, periodName } from "@mixto/widgets-kit/compared-name";
import { ComparisonNote } from "@mixto/widgets-kit/comparison-note";
import { pointSelection } from "@mixto/widgets-kit/control";
import {
  type Contrast,
  companionsOf,
  contrastsOf,
  figuresView,
  headsOf,
  marksOf,
  measureOf,
  projectedOf,
  type ShownLine,
  summaryOf,
} from "@mixto/widgets-kit/figures";
import { startsOf } from "@mixto/widgets-kit/gathered";
import {
  Headline,
  MeasurePicker,
  partialText,
  type SaidSummary,
  saySummary,
} from "@mixto/widgets-kit/headline";
import { ChartLegend, lineSample } from "@mixto/widgets-kit/legend";
import { contrastIn, spanIn } from "@mixto/widgets-kit/named-columns";
import {
  comparisonFailed,
  comparisonPending,
  writers as makeWriters,
} from "@mixto/widgets-kit/numbers";
import {
  aroundOf,
  EDGE_TO_EDGE,
  PLOT_NOTE as NOTE,
  type PlotChart,
  PlotColumns,
  PlotRuler,
  usePlotRoom,
} from "@mixto/widgets-kit/plot-columns";
import { Pointed } from "@mixto/widgets-kit/pointed";
import {
  isRoomy,
  type NameWithCalculation,
  partsOf,
  type SeriesPart,
  type SeriesPlan,
  seriesFields,
  seriesOption,
  seriesPick,
  tellApart,
} from "@mixto/widgets-kit/series";
import { wholeFigure } from "@mixto/widgets-kit/wholes";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo, useRef, useState } from "react";

import { settled } from "./axis-start";

import { type LineOptions, readOptions } from "./options";

/** Between the name of a line and the first column. */
const LEAD_AIR = 8;

/** What is drawn: one line per column of `values`, with its projection if it has one. */
export function linePlan(
  main: WidgetResult,
  chosen: LineOptions,
  withCalculation?: NameWithCalculation,
): SeriesPlan {
  // Each projection continues the value in its same place; a value without a pair goes without it.
  const projections = main.slots.projection?.length ?? 0;
  const parts = partsOf(main, "values", chosen.names, {
    type: "line",
    projection: null,
    valueAxis: 0,
    stack: chosen.area === "stacked" ? "values" : null,
    area: false,
  });
  const plan: SeriesPlan = {
    axis: "axis",
    series: tellApart(main, parts, withCalculation).map((part) => ({
      ...part,
      tone: chosen.styles[part.position],
      color: chosen.colors[part.position],
      projection: part.position < projections ? "projection" : part.projection,
    })),
    valueAxes: [{ slot: "values", form: chosen.form }],
    horizontal: false,
    marks: chosen.marks,
    endValues: chosen.endValues,
    smooth: chosen.smooth,
    axes: chosen.axes,
    look: chosen.look,
    showValueAxis: chosen.figures !== "none",
    pointed: chosen.showCard,
  };
  return settled(main, plan, chosen);
}

/**
 * Each line with the color of its place among all of them, as the panel shows it: seen on its own,
 * or before a gray one, it does not take that of another.
 */
const withPlaces = (parts: readonly SeriesPart[]): SeriesPart[] =>
  parts.map((part, place) => ({
    ...part,
    color: part.color ?? (part.tone === undefined ? ACCENTS[place % ACCENTS.length] : undefined),
  }));

/** The plan with only some of its parts, in the order given: the marks follow their line. */
export function planWith(plan: SeriesPlan, parts: readonly SeriesPart[]): SeriesPlan {
  return {
    ...plan,
    series: parts,
    marks: {
      ...plan.marks,
      annotations: plan.marks.annotations.flatMap((note) => {
        const series = parts.findIndex((part) => part.position === note.series);
        return series < 0 ? [] : [{ ...note, series }];
      }),
    },
  };
}

/** The words of a text, each of which has to fit by itself. */
export const wordsOf = (text: string): readonly string[] => text.split(/\s+/).filter(Boolean);

/**
 * Line and area (ADR 0192). The figures go in columns, each one over its point, with what it is
 * compared with under it (ADR 0339); without room for them, or if whoever builds the page prefers
 * it, on an axis at the side, with the legend on top. States are drawn by the viewer; colors, the
 * dotting of the projection and mark style, by the layer with the theme; numbers, by the format
 * function (ADR 0194).
 */
export default function LineChart({
  data,
  format,
  options,
  locale,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.lineChart");
  const f = useTranslations("widgets.figures");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const main = data?.main;
  const write = useMemo(() => makeWriters(format), [format]);
  const box = useRef<HTMLDivElement>(null);
  const room = usePlotRoom(box);
  const [measure, setMeasure] = useState(0);
  const [against, setAgainst] = useState<string | null>(null);
  const title = useCellTitle();
  const { environment } = format;

  /** The names of what the query compares with: beside «vs», and as its line says it. */
  const period = useMemo(
    () =>
      main && chosen.showCompared
        ? periodName(main, chosen.showPeriods, write, f, chosen.words.compared)
        : null,
    [main, chosen, write, f],
  );

  /** What the line itself is called beside the one it is compared with. */
  const current = useMemo(() => {
    const dates =
      main?.comparison && "periods" in main.comparison && main.comparison.periods?.current;
    return period?.whole && dates ? write.period(dates.from, dates.to).text : f("now");
  }, [main, period, write, f]);

  // Each series with its comparison carries the name of what it is against (ADR 0264).
  const plan = useMemo(() => {
    if (!main) return null;
    const asked = linePlan(main, chosen, (name, agg) => shared("seriesCalculation", { name, agg }));
    const drawn = { ...asked, series: withPlaces(asked.series) };
    // Without `compared`, the comparison line is not drawn.
    const compared = chosen.showCompared
      ? comparedNames(main, chosen.showPeriods, write, shared, chosen.words.compared)
      : null;
    if (!compared) return drawn;
    return {
      ...drawn,
      series: drawn.series.map((part) => ({ ...part, compared: compared(part.name) })),
    };
  }, [main, chosen, shared, write]);

  /** Which lines are seen, what the only one is compared with, and which of that is drawn. */
  const seen = useMemo(() => {
    if (!main || !plan) return null;
    const solid = plan.series.filter((part) => part.tone === undefined);
    const picked = chosen.measures === "single" && solid.length > 1;
    const place = Math.min(measure, solid.length - 1);
    const lines = picked ? solid.slice(place, place + 1) : solid;
    const [only, another] = lines;
    const quiet =
      picked && only
        ? companionsOf(plan.series, only)
        : plan.series.filter((part) => part.tone !== undefined);
    const contrasts =
      only && !another ? contrastsOf(main, only, quiet, period, write.comparable) : [];
    const contrast = contrasts.find(({ key }) => key === against) ?? contrasts[0] ?? null;
    const apart = quiet.filter(
      (part) => !contrasts.some(({ position }) => position === part.position),
    );
    return { solid, quiet, picked, lines, contrasts, contrast, apart };
  }, [main, plan, chosen, measure, against, period, write]);

  const texts = useMemo(
    () => ({
      difference: chosen.words.difference || f("difference"),
      called: chosen.words.difference,
      versus: (name: string) => shared("versus", { value: name }),
      inPoints: (name: string) => f("inPoints", { name }),
      choose: (name: string) => t("drawContrast", { name }),
    }),
    [t, f, shared, chosen],
  );
  const keys = useMemo(() => (main ? measureOf(main, "axis", 0) : null), [main]);
  // While days are missing it is not said whether a change is good (ADR 0264).
  const open = seen?.contrast?.position === null && !!main && comparisonPending(main);
  const goodWhen = open && !chosen.judgeOpenPeriod ? "neither" : chosen.goodWhen;

  /** The lines say their names where they start: beside a scale there is no room for them. */
  const named = chosen.showLegend && chosen.figures === "columns";
  const inTable = chosen.figures === "columns" || chosen.figures === "both";
  const { margins } = chosen;
  /** Somebody said how far the drawing goes from the edges of the card. */
  const roomy = isRoomy(margins);
  /** The figures in columns, if they are asked for and fit. */
  const figures = useMemo(() => {
    if (!main || !seen || !keys || !room || !inTable) return null;
    const shown: ShownLine[] = [...seen.lines, ...seen.apart].map((part) => ({
      ...measureOf(main, part.slot, part.position),
      key: `${part.slot}:${part.position}`,
      name: part.name,
      swatch:
        seen.lines.length + seen.apart.length > 1
          ? lineSample({ ...part, inColumns: true })
          : undefined,
      projected: projectedOf(main, part, write.comparable),
    }));
    const view = figuresView(
      {
        lines: shown,
        contrasts: seen.apart.length > 0 ? [] : seen.contrasts,
        chosen: seen.contrast,
        choose: setAgainst,
        differences: chosen.differences,
        showValues: chosen.showValues,
        columnDays: chosen.columnDays,
        changeDecimals: chosen.changeDecimals,
        goodWhen,
        form: chosen.form,
        keys: keys.values,
        axis: keys.column,
        margins,
      },
      room,
      write,
      environment,
      texts,
      // What else goes where the names do: the marks of the scale or, without one, where it begins. That
      // one goes down word by word, and a word is never cut.
      chosen.figures === "both"
        ? marksOf(shown, chosen.form, chosen.axes, write)
        : chosen.showStart
          ? wordsOf(t("begins", { value: "" }))
          : [],
    );
    return view && { ...view, shown };
  }, [main, seen, keys, room, inTable, chosen, margins, goodWhen, write, environment, texts, t]);

  const inColumns = figures !== null;
  /** The stroke of something the line is compared with. */
  const swatchOf = (contrast: Contrast | null) =>
    contrast === null
      ? ""
      : lineSample({
          ...(contrast.position === null
            ? { color: chosen.look.comparedColor, dashed: chosen.look.comparedStroke === "dashed" }
            : seen?.quiet.find((part) => part.position === contrast.position)),
          // Beside a single line the layer writes its grays darker, with columns or without them.
          inColumns: true,
        });

  const drawn = useMemo(() => {
    // Neither its margins nor whether the figures fit are known until the box is measured.
    if (!main || !plan || !seen || ((inTable || roomy) && !room)) return null;
    const around = roomy && room ? aroundOf(room, margins) : undefined;
    if (!figures || !room) {
      const all = seen.picked ? [...seen.lines, ...seen.quiet] : plan.series;
      // Next to a single line what it is compared with goes in gray, as in columns; and what goes
      // with it has no comparison of its own.
      const parts =
        seen.lines.length > 1
          ? all
          : all.map((part) =>
              part.tone === undefined
                ? { ...part, comparedQuiet: true }
                : { ...part, compared: undefined },
            );
      return { ...settled(main, planWith(plan, parts), chosen), margins: around };
    }
    const { contrast } = seen;
    const fits = (text: string) =>
      room.widthOf(text) <= figures.split.start - room.inset - LEAD_AIR;
    const one = seen.lines.length === 1 && seen.apart.length === 0;
    // A goal is a mark to get to: it stays whatever the line is compared with.
    const beside = seen.quiet.filter(
      (part) =>
        part.position === contrast?.position ||
        (part.tone === "target" && seen.contrasts.some((one) => one.position === part.position)),
    );
    const parts = seen.lines.map((part) => {
      if (!one) return { ...part, lead: named ? part.name : undefined };
      const period = contrast?.position === null;
      return {
        ...part,
        lead:
          contrast && named ? (period ? chosen.words.current || current : part.name) : undefined,
        // Only what is chosen is drawn beside it.
        compared: period ? part.compared : undefined,
        comparedQuiet: period,
        comparedLead:
          period && named
            ? ([contrast.lead, contrast.name].find(fits) ?? contrast.brief ?? contrast.name)
            : undefined,
      };
    });
    const others = [...beside, ...seen.apart].map((part) => ({
      ...part,
      compared: one ? undefined : part.compared,
      lead: named ? part.name : undefined,
    }));
    return {
      ...settled(main, planWith(plan, [...parts, ...others]), chosen),
      columns: {
        start: figures.split.start,
        inset: room.inset,
        scale: chosen.figures === "both",
        // The value is put by whoever draws: only there it is known where the axis begins.
        begins: chosen.showStart ? t("begins", { value: "{value}" }) : undefined,
      },
      margins: around,
    };
  }, [main, plan, seen, chosen, current, margins, roomy, inTable, named, figures, room, t]);

  const { currency } = environment;
  const option = useMemo(
    () => (main && drawn ? seriesOption(main, drawn, currency) : null),
    [main, drawn, currency],
  );
  // With interactions in `select`, a point or a category is chosen with a click (ADR 0205).
  const selection = pointSelection(interactions);
  const onPick = main && drawn ? seriesPick(selection, seriesFields(main, drawn)) : undefined;
  // Until task 22 the chart is not chosen with the keyboard, and the name says so.
  const chartLabel = (chart: string) => (selection ? shared("pickByPointer", { chart }) : chart);
  if (!data || !main || !plan || !seen || !keys) return null;
  if (plan.series.length === 0) {
    return <p className="m-0 text-body text-muted-foreground">{t("empty")}</p>;
  }

  const names = (drawn ?? plan).series.map((part) => part.name);
  const series = names.join(", ");
  const how = chosen.headline === "last" ? "last" : "total";
  /** How the category of a row is said, short and whole. */
  const [daily, starts] = [dayByDay(keys.values), startsOf(keys.values)];
  const headOf = (row: number) =>
    headsOf(
      { keys: [keys.values[row]], axis: keys.column },
      [{ from: 0, to: 0 }],
      write,
      environment,
      { daily, starts },
    ).heads[0];
  /** On its own a day says its month too: it has no other beside it. */
  const shortOf = (row: number) => {
    const key = keys.values[row];
    return keys.column?.type === "date" && typeof key === "string" && key !== ""
      ? (spanIn(keys, { from: row, to: row }, write, environment) ?? "")
      : (headOf(row)?.text ?? "");
  };
  const whenOf = (row: number | null): string =>
    row !== null
      ? shortOf(row)
      : (spanIn(keys, { from: 0, to: keys.values.length - 1 }, write, environment) ?? f("total"));
  /** What sums up a line, written: its figure, what it is compared with and the change. */
  const say = (part: SeriesPart, contrast: Contrast | null): SaidSummary | null => {
    const own = measureOf(main, part.slot, part.position);
    const summary = summaryOf(own, contrast, how, wholeFigure(data, "whole", part, contrast));
    if (!summary) return null;
    return saySummary({
      name: part.name,
      when: whenOf(summary.row),
      own,
      contrast:
        contrast &&
        contrastIn(contrast, summary.row === null ? null : { from: summary.row, to: summary.row }, {
          main,
          axis: keys,
          write,
          writtenIn: environment,
          t: f,
        }),
      summary,
      swatch: swatchOf(contrast),
      form: chosen.form,
      changeDecimals: chosen.changeDecimals,
      goodWhen,
      write,
      shared,
    });
  };
  /** The lines that can be looked at one by one, each compared as the one that is seen. */
  const picks = seen.picked
    ? seen.solid.map((part) => {
        const beside = companionsOf(plan.series, part);
        const contrasts = contrastsOf(main, part, beside, period, write.comparable);
        const contrast = contrasts.find(({ key }) => key === seen.contrast?.key) ?? null;
        return {
          key: `${part.slot}:${part.position}`,
          name: part.name,
          summary: say(part, contrast),
        };
      })
    : [];
  const edges = figures !== null || picks.length > 0 || roomy;
  const [only, another] = seen.lines;
  const summed = chosen.headline !== "none" && only && !another ? only : null;
  // Against everything it is compared with, and always in the same order: choosing what is drawn
  // does not move what is read.
  const [headline = null, ...also] = summed
    ? (seen.contrasts.length > 0 ? seen.contrasts : [null]).flatMap((one) => say(summed, one) ?? [])
    : [];
  /** Each stroke goes with its name beside the figure: a legend would say them again. */
  const partial = partialText([headline, ...also], f);
  const allSaid = headline !== null && seen.apart.length === 0;
  const chart = (parts?: PlotChart) =>
    option ? (
      <WidgetChart
        option={option}
        label={chartLabel(t("label", { series }))}
        locale={locale}
        format={format}
        onPick={onPick}
        onPoint={parts?.onPoint}
        pointing={parts?.pointing}
      />
    ) : null;
  const legend = drawn?.series ?? plan.series;
  const projects = seen.lines.some((part) => part.projection !== null);
  const notes = (
    <>
      {projects ? <p className={NOTE}>{t("projected")}</p> : null}
      {partial === null ? null : <p className={NOTE}>{partial}</p>}
    </>
  );
  return (
    <div
      ref={box}
      className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${edges ? EDGE_TO_EDGE : ""}`}
    >
      <PlotRuler />
      <div className={`flex min-w-0 flex-col gap-1 pb-2 empty:hidden ${edges ? "px-card" : ""}`}>
        {headline ? (
          <CellBeside>
            <Headline summary={headline} also={also} title={title} t={f} shared={shared} />
          </CellBeside>
        ) : null}
        {!(figures && named) && chosen.showLegend && legend.length > 1 && !allSaid ? (
          <ChartLegend
            names={names}
            lines={legend.map((part) => part.tone)}
            inColumns={inColumns}
            colors={legend.map((part) => (part.tone === "muted" ? undefined : part.color))}
          />
        ) : null}
        {notes}
        {/* The dates it compares with are said by its line; without it, or without figures, here. */}
        {comparisonFailed(main) ||
        (!(figures && named) && chosen.showCompared && !headline?.base?.dated) ? (
          <ComparisonNote result={main} write={write} t={shared} showPeriods={chosen.showPeriods} />
        ) : figures && open ? (
          <p className={NOTE}>{f("open")}</p>
        ) : null}
      </div>
      {figures && room ? (
        <PlotColumns
          room={room}
          split={figures.split}
          count={keys.values.length}
          groups={figures.groups}
          heads={figures.heads}
          corner={{ title: chosen.axes.categoryTitle, text: figures.corner }}
          place={chosen.tablePlace}
          dated={chosen.axes.showCategories}
          ruled={chosen.axes.gridLines}
          strips={[
            {
              key: "lines",
              label: f("figures", { series }),
              above: figures.above,
              below: figures.below,
              chart,
            },
          ]}
          shaded={(row) => isShaded(chosen.shade, keys.values[row])}
          card={
            chosen.showCard
              ? (row) => (
                  <Pointed
                    row={row}
                    title={headOf(row)?.full ?? ""}
                    lines={figures.shown}
                    contrast={figures.shown.length > 1 ? null : seen.contrast}
                    swatches={{
                      own: only ? lineSample(only) : "",
                      against: swatchOf(seen.contrast),
                    }}
                    chosen={{ ...chosen, goodWhen }}
                    write={write}
                    t={f}
                    shared={shared}
                  />
                )
              : null
          }
        />
      ) : (
        <div
          className={`flex min-h-0 min-w-0 flex-1 flex-col ${picks.length > 0 && !roomy ? "px-card pb-card" : ""}`}
        >
          {chart()}
        </div>
      )}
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

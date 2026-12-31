import type { WidgetViewProps } from "@mixto/widgets";
import type { FigureTexts } from "@mixto/widgets-kit/figures";
import { namesIn } from "@mixto/widgets-kit/named-columns";
import { writers as makeWriters } from "@mixto/widgets-kit/numbers";
import {
  EDGE_TO_EDGE,
  PLOT_NOTE,
  PlotCard,
  PlotColumns,
  type PlotRoom,
  PlotRuler,
  usePlotRoom,
} from "@mixto/widgets-kit/plot-columns";
import { Told } from "@mixto/widgets-kit/told";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { type Dated, datesResult, goalColumns, ROOMY } from "./columns";
import { factsOf, type Named, Names, Summary, widthOfFacts } from "./facts";
import { type Drawing, type GoalOptions, readOptions } from "./options";
import { PathDrawing } from "./path";
import { PlainGauge } from "./plain";
import { type Reading, readGoal } from "./read";
import { hueOf, Sample } from "./samples";
import { type Sayer, sayerOf } from "./say";
import { ARC_ROOM, Arc, Band, evenName, goalNamed, namesOf, partsOf } from "./whole";

/** How a goal is drawn: what was asked for, if there are dates for it. */
function drawingOf(reading: Reading, form: Drawing, width: number): "path" | "band" | "arc" {
  const dated = reading.kind === "run" || reading.kind === "level";
  if (form === "band" || form === "arc") return form;
  if (!dated) return "band";
  // Without room for its dates, a total still fits in a bar. What does not add up only says
  // something date by date.
  return form === "path" || reading.kind === "level" || width >= ROOMY ? "path" : "band";
}

/** What is said of the date somebody points at. */
function DateCard({
  row,
  reading,
  name,
  say,
}: {
  row: number;
  reading: Dated;
  name: string;
  say: Sayer;
}) {
  const { t, f } = say;
  const { step } = reading.dates;
  if (reading.kind === "level") {
    const value = reading.values[row] ?? null;
    const goal = reading.of.goals[row] ?? null;
    const before = reading.values.slice(0, row).findLast((one) => one !== null) ?? null;
    if (value === null)
      return <PlotCard title={name} lines={[]} outcome={null} note={t("notYet")} />;
    return (
      <PlotCard
        title={name}
        lines={[
          { key: "value", name: say.what, text: say.amount(value), strong: true },
          ...(goal === null ? [] : [{ key: "goal", name: say.goalName, text: say.amount(goal) }]),
        ]}
        outcome={
          goal === null
            ? null
            : {
                key: "gap",
                name: f("difference"),
                text: say.gap(value - goal),
                tone: say.tone(value - goal),
                strong: true,
              }
        }
        note={before === null ? null : t("before", { amount: say.gap(value - before), step })}
      />
    );
  }
  const { run, even, passed, estimate, goal, done } = reading.of;
  const own = reading.values[row] ?? null;
  const real = row < passed;
  const total = real
    ? (run[row] ?? done)
    : estimate
      ? done + estimate.each.slice(0, row - passed + 1).reduce((all, one) => all + one, 0)
      : null;
  const expected = even[row] ?? goal;
  const gap = total === null ? null : total - expected;
  return (
    <PlotCard
      title={name}
      lines={[
        ...(real ? [{ key: "own", name: t("inStep", { step }), text: say.amount(own ?? 0) }] : []),
        ...(total === null
          ? []
          : [
              {
                key: "total",
                name: t(real ? "sum" : "wouldBe"),
                text: say.amount(total),
                strong: true,
              },
            ]),
        { key: "even", name: t("evenPace"), text: say.amount(expected) },
      ]}
      outcome={
        gap === null
          ? null
          : {
              key: "gap",
              name: f("difference"),
              text: say.gap(gap),
              tone: say.tone(gap),
              strong: true,
            }
      }
      note={t("ofGoal", { share: say.share((total ?? expected) / goal) })}
    />
  );
}

/**
 * How much of a goal is done (ADR 0367). With dates, how it is coming along: what was expected by
 * now, what is missing and where it ends if it goes on like this. Which figures are drawn, how the
 * goal is read and all that is said of it are options.
 */
function Goal({ view: { data, format, options } }: { view: WidgetViewProps<ReactNode> }) {
  const t = useTranslations("widgets.goalGauge");
  const f = useTranslations("widgets.figures");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const write = useMemo(() => makeWriters(format), [format]);
  const { environment } = format;
  const box = useRef<HTMLDivElement>(null);
  const room = usePlotRoom(box);
  const [marked, setMarked] = useState(false);
  const main = data?.main;
  const reading = useMemo(
    () => (main ? readGoal(main, chosen, environment.weekStart, write.comparable) : null),
    [main, chosen, environment.weekStart, write],
  );
  const say = useMemo(
    () => reading && sayerOf({ reading, chosen, write, environment, t, f, shared }),
    [reading, chosen, write, environment, t, f, shared],
  );
  const texts = useMemo(
    (): FigureTexts => ({
      difference: f("difference"),
      versus: (name) => shared("versus", { value: name }),
      inPoints: (name) => f("inPoints", { name }),
      choose: (name) => name,
      thousands: (unit) => (unit === undefined ? f("thousands") : f("thousandsOf", { unit })),
      inPercent: f("inPercent"),
    }),
    [f, shared],
  );
  const drawing = reading && room ? drawingOf(reading, chosen.form, room.width) : null;
  const drawn = useMemo((): readonly Named[] => {
    if (reading?.kind !== "run") return [];
    return [
      { key: "line", kind: "line", name: t("soFar") },
      ...(reading.of.estimate ? [{ key: "ahead", kind: "ahead" as const, name: t("atPace") }] : []),
      ...(chosen.showPace ? [{ key: "even", kind: "even" as const, name: t("evenPace") }] : []),
    ];
  }, [reading, chosen, t]);
  const columns = useMemo(() => {
    if (drawing !== "path" || !room || !say || !reading) return null;
    if (reading.kind !== "run" && reading.kind !== "level") return null;
    const names = drawn.map(({ name }) => name);
    return goalColumns({ reading, room, chosen, say, names, write, environment, texts });
  }, [drawing, room, say, reading, drawn, chosen, write, environment, texts]);

  if (!reading || !say) return null;
  const frame = (children: ReactNode) => (
    <div
      ref={box}
      // What is chosen over the drawing is painted a little beyond its text.
      className={`relative -mt-1 flex min-h-0 min-w-0 flex-1 flex-col gap-3 pt-1 ${EDGE_TO_EDGE}`}
    >
      <PlotRuler />
      {children}
    </div>
  );
  if (reading.kind === "none") {
    const { why, value, goal } = reading;
    return frame(
      <div className="flex min-w-0 flex-col gap-1 px-card pb-card">
        {value === null || why === "cut" ? null : (
          <Told
            said={{ label: say.what, figure: say.amount(value), unit: "" }}
            marked={false}
            onMark={null}
            hint=""
          />
        )}
        <p className={PLOT_NOTE}>
          {why === "otherUnit"
            ? shared("goalOtherUnit", { goal: write.value(goal?.column, chosen)(goal?.value) })
            : t(why)}
        </p>
      </div>,
    );
  }

  const hue = hueOf(reading.of, chosen);
  const small = !room || room.width < ROOMY;
  const tight = small && drawing !== "path" && chosen.showSummary;
  const facts = factsOf(
    reading,
    say,
    chosen,
    tight
      ? {
          gap:
            reading.of.missing > 0 ? (
              <Sample kind={drawing === "arc" ? "rest" : "left"} hue={hue} chosen={chosen} />
            ) : (
              <Sample kind="extra" hue={hue} chosen={chosen} />
            ),
          close: <Sample kind="soon" hue={hue} chosen={chosen} />,
        }
      : null,
  );
  const dated = reading.kind === "level" && columns !== null;
  // All of them as large only if they go in one line: one alone under the others would be lost.
  const inLine =
    room !== null &&
    widthOfFacts(drawing === "arc" ? { ...facts, lead: null } : facts, room.widthOf) <=
      room.width - room.inset * 2 - (drawing === "arc" ? ARC_ROOM : 0);
  const summary = (which: "all" | "first" | "rest") => (
    <Summary
      facts={facts}
      first={which !== "rest"}
      rest={which !== "first"}
      marked={marked}
      onMark={dated ? () => setMarked((before) => !before) : null}
      hint={t("tell")}
      small={!inLine || tight}
      split={small}
    />
  );
  const share = write.progress(Math.max(0, reading.of.share));
  // What a screen reader hears of the drawing. Its value is the written one, with its decimal.
  const meter = (
    <meter
      className="sr-only"
      min={0}
      max={100}
      value={Math.round(Math.min(share.shown, 1) * 1000) / 10}
      aria-label={t("label")}
      aria-valuetext={share.text}
    >
      {share.text}
    </meter>
  );
  if (!room || drawing === null) {
    return frame(
      <>
        {meter}
        {chosen.showSummary ? <div className="px-card pb-card">{summary("all")}</div> : null}
      </>,
    );
  }
  if (drawing === "path" && columns && reading.kind !== "single") {
    return frame(
      <>
        {meter}
        {chosen.showSummary || (drawn.length > 1 && !columns.beside) ? (
          <div className="flex min-w-0 flex-col gap-3 px-card">
            {chosen.showSummary ? summary("all") : null}
            {drawn.length > 1 && !columns.beside ? (
              <Names names={drawn} hue={hue} chosen={chosen} />
            ) : null}
          </div>
        ) : null}
        <Dates
          reading={reading}
          room={room}
          columns={columns}
          drawn={drawn}
          marked={marked}
          chosen={chosen}
          say={say}
          names={namesIn(
            datesResult(reading).main,
            datesResult(reading).keys,
            "",
            write,
            environment.locale,
          )}
        />
      </>,
    );
  }
  // Without its name beside it, a mark in the middle says nothing.
  const parts = partsOf(reading, tight ? { ...chosen, showPace: false } : chosen);
  const names = tight ? null : namesOf(parts, reading, say, chosen);
  const width = room.width - room.inset * 2;
  if (drawing === "band") {
    return frame(
      <div className="flex min-w-0 flex-col gap-3 px-card pb-card">
        {meter}
        {chosen.showSummary ? summary(tight ? "first" : "all") : null}
        <Band
          parts={parts}
          names={names}
          across={width}
          hue={hue}
          chosen={chosen}
          say={say}
          widthOf={room.widthOf}
        />
        {tight ? summary("rest") : null}
      </div>,
    );
  }
  const beside: readonly Named[] = [
    ...(names ?? []).map((one) => (one.kind === "left" ? { ...one, kind: "rest" as const } : one)),
    ...(names ? evenName(parts, say) : []),
    ...goalNamed(parts, say, chosen),
  ];
  return frame(
    <div
      className={`flex min-w-0 flex-1 gap-3 px-card pb-card ${small ? "flex-col items-center" : "items-center gap-x-10"}`}
    >
      {meter}
      <Arc
        parts={parts}
        reading={reading}
        hue={hue}
        chosen={chosen}
        say={say}
        widthOf={room.widthOf}
      />
      <div className={`flex min-w-0 flex-col gap-3 ${small ? "self-stretch" : "flex-1"}`}>
        {chosen.showSummary ? summary("rest") : null}
        {beside.length > 0 ? <Names names={beside} hue={hue} chosen={chosen} /> : null}
      </div>
    </div>,
  );
}

function Dates({
  reading,
  room,
  columns,
  drawn,
  marked,
  chosen,
  say,
  names,
}: {
  reading: Dated;
  room: PlotRoom;
  columns: NonNullable<ReturnType<typeof goalColumns>>;
  drawn: readonly Named[];
  marked: boolean;
  chosen: GoalOptions;
  say: Sayer;
  /** What each date is called, whole. */
  names: readonly string[];
}) {
  const { t, f } = say;
  const { split, groups, heads, corner, rows, beside, closes } = columns;
  // A point is of its date and not of how it all ends: its color does not say more than that.
  const hue = hueOf(reading.kind === "run" ? reading.of : null, chosen);
  const hits = reading.kind === "level" ? reading.of.hits : null;
  return (
    <PlotColumns
      room={room}
      split={split}
      count={reading.dates.days.length}
      groups={groups}
      heads={heads}
      corner={corner === null ? null : { title: "", text: corner }}
      end={closes ? t("close") : undefined}
      place="top"
      strips={[
        {
          key: "goal",
          label: f("figures", { series: say.what }),
          above: rows ?? [],
          below: [],
          chart: (plot) => (
            <>
              <PathDrawing
                reading={reading}
                asked={{
                  width: room.width,
                  split,
                  plot,
                  chosen,
                  say,
                  hue,
                  closes,
                  scale: rows === null && chosen.figures !== "none",
                  widthOf: room.widthOf,
                }}
              />
              {beside ? (
                <div className="absolute top-4 left-card">
                  <Names names={drawn} hue={hue} chosen={chosen} className="flex-col gap-1.5" />
                </div>
              ) : null}
            </>
          ),
        },
      ]}
      shaded={() => false}
      marked={marked && hits ? (row) => hits[row] === true : undefined}
      card={
        chosen.showCard
          ? (row) => <DateCard row={row} reading={reading} name={names[row] ?? ""} say={say} />
          : null
      }
    />
  );
}

/** One made before looks as it did: its gauge is another drawing, with its own texts. */
export default function GoalGauge(props: WidgetViewProps<ReactNode>) {
  return readOptions(props.options).form === "plain" ? (
    <PlainGauge view={props} />
  ) : (
    <Goal view={props} />
  );
}

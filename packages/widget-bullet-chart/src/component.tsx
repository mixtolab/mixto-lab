import type { WidgetViewProps } from "@mixto/widgets";
import type { FigureTexts } from "@mixto/widgets-kit/figures";
import { writers as makeWriters } from "@mixto/widgets-kit/numbers";
import {
  type CardLine,
  EDGE_TO_EDGE,
  PLOT_NOTE,
  PlotCard,
  PlotColumns,
  type PlotRoom,
  PlotRuler,
  usePlotRoom,
} from "@mixto/widgets-kit/plot-columns";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { type Dated, rangeColumns } from "./columns";
import { factsOf, Summary } from "./facts";
import { ScaleDrawing, StatesStrip } from "./level";
import { type BulletOptions, readOptions } from "./options";
import { alarmTone } from "./paint";
import { PathDrawing } from "./path";
import { PlainBullet } from "./plain";
import { type Listed, type Placed, readRange } from "./read";
import { Rows } from "./rows";
import { goalZones, type Known, placesOf, type Sayer, sayerOf, zoneNames } from "./say";

/** From how wide a cell its dates fit one beside another. */
const ROOMY = 480;

/** What is said of a figure somebody points at. */
function PlaceCard({
  title,
  place,
  chosen,
  say,
  withRange,
}: {
  title: string;
  place: Placed;
  chosen: BulletOptions;
  say: Sayer;
  /** The range is its own one, and nothing else says it. */
  withRange: boolean;
}) {
  const { t } = say;
  const { value, judged, zones, goal } = place;
  if (value === null)
    return <PlotCard title={title} lines={[]} outcome={null} note={t("noData")} />;
  const range = withRange ? say.range(zones) : "";
  const lines: CardLine[] = [
    { key: "value", name: say.what, text: say.amount(value), strong: true },
    ...(judged
      ? [
          {
            key: "zone",
            name: t("zone"),
            text: judged.zone.name,
            tone: judged.off ? alarmTone(chosen) : ("plain" as const),
          },
        ]
      : []),
    ...(range === "" ? [] : [{ key: "range", name: t("range"), text: range }]),
    ...(goal !== null && chosen.showGoal
      ? [{ key: "goal", name: t("goal"), text: say.amount(goal) }]
      : []),
  ];
  return (
    <PlotCard
      title={title}
      lines={lines}
      outcome={
        judged?.off && say.tidy(judged.out) !== 0
          ? {
              key: "out",
              name: t(judged.over ? "overLimit" : "underLimit"),
              text: say.distance(judged.out),
              tone: alarmTone(chosen),
              strong: true,
            }
          : null
      }
      note={judged?.off && say.tidy(judged.out) === 0 ? t("edge") : null}
    />
  );
}

/**
 * A figure in its range (ADR 0376): whether it is where it has to be and since when. The same piece
 * reads one figure, one along its dates or several at once; from where to where each zone goes, what
 * it is called and whether it is good to be in it is said by whoever builds the page.
 */
function Range({ view: { data, format, options } }: { view: WidgetViewProps<ReactNode> }) {
  const t = useTranslations("widgets.bulletChart");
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
    () => (main ? readRange(main, chosen, write.comparable, zoneNames(t), goalZones(t)) : null),
    [main, chosen, write, t],
  );
  const known: Known | null = reading === null || reading.kind === "none" ? null : reading;
  const say = useMemo(
    () => known && sayerOf({ reading: known, chosen, write, environment, t, shared }),
    [known, chosen, write, environment, t, shared],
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

  if (!reading) return null;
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
  const note = (text: string) => <p className={`${PLOT_NOTE} px-card`}>{text}</p>;
  if (!known || !say) {
    return frame(
      <div className="pb-card">{note(reading.kind === "none" ? t(reading.why) : "")}</div>,
    );
  }

  const small = room !== null && room.width < ROOMY;
  const path =
    known.kind === "dates" && (chosen.form === "path" || (chosen.form === "auto" && !small));
  const nameOf = (row: Listed) => (known.kind === "names" ? write.of(known.label)(row.name) : "");
  const places = placesOf(known);
  const tells = (path || known.kind === "names") && places.some(({ judged }) => judged?.known);
  const facts = factsOf(known, say, chosen, {
    nameOf,
    headline: (name, when) => f("headline", { name, when }),
    dated: path,
  });
  const place =
    known.kind === "one"
      ? known.place
      : known.kind === "dates"
        ? known.places[known.now]
        : undefined;
  const said =
    place && place.value !== null && place.judged
      ? t("reading", { value: say.amount(place.value), zone: place.judged.zone.name })
      : null;
  const unranged = places.every(({ zones }) => zones.length === 0);
  const above = (
    <>
      {said === null ? null : <p className="sr-only">{said}</p>}
      {chosen.showSummary && facts.length > 0 ? (
        <div className="px-card">
          <Summary
            facts={facts}
            small={small}
            marked={marked}
            onMark={tells ? () => setMarked((before) => !before) : null}
            hint={t("tell")}
          />
        </div>
      ) : null}
      {unranged ? note(t("noRange")) : null}
      {known.cut ? note(t("cut")) : null}
    </>
  );
  if (!room) return frame(above);

  if (known.kind === "names") {
    return frame(
      <>
        {above}
        <Rows
          reading={known}
          room={room}
          chosen={chosen}
          say={say}
          marked={marked}
          locale={environment.locale}
          nameOf={nameOf}
          card={
            chosen.showCard
              ? (row) => (
                  <PlaceCard
                    title={nameOf(row)}
                    place={row}
                    chosen={chosen}
                    say={say}
                    withRange={!known.even}
                  />
                )
              : null
          }
        />
      </>,
    );
  }
  const dated = (reading: Dated) =>
    rangeColumns({ reading, room, chosen, say, write, environment, texts });
  if (path) {
    return frame(
      <>
        {above}
        <Dates
          reading={known}
          columns={dated(known)}
          room={room}
          chosen={chosen}
          say={say}
          marked={marked}
          label={f("figures", { series: say.what })}
        />
      </>,
    );
  }
  const across = room.width - room.inset * 2;
  const columns = known.kind === "dates" ? dated(known) : null;
  return frame(
    <>
      {above}
      <div className="flex min-w-0 flex-col gap-3 px-card pb-card">
        {place?.judged ? (
          <ScaleDrawing
            place={place}
            judged={place.judged}
            across={across}
            chosen={chosen}
            say={say}
            widthOf={room.widthOf}
          />
        ) : null}
        {known.kind === "dates" && columns && !unranged ? (
          <StatesStrip
            reading={known}
            across={across}
            chosen={chosen}
            say={say}
            names={columns.names}
            ends={columns.ends}
            card={
              chosen.showCard
                ? (row) => {
                    const one = known.places[row];
                    return one ? (
                      <PlaceCard
                        title={columns.names[row] ?? ""}
                        place={one}
                        chosen={chosen}
                        say={say}
                        withRange={!known.even}
                      />
                    ) : null;
                  }
                : null
            }
          />
        ) : null}
      </div>
    </>,
  );
}

function Dates({
  reading,
  columns: { split, groups, heads, corner, rows, names },
  room,
  chosen,
  say,
  marked,
  label,
}: {
  reading: Dated;
  columns: ReturnType<typeof rangeColumns>;
  room: PlotRoom;
  chosen: BulletOptions;
  say: Sayer;
  marked: boolean;
  label: string;
}) {
  const { places } = reading;
  return (
    <PlotColumns
      room={room}
      split={split}
      count={places.length}
      groups={groups}
      heads={heads}
      corner={corner === null ? null : { title: "", text: corner }}
      place="top"
      strips={[
        {
          key: "range",
          label,
          above: rows,
          below: [],
          chart: (plot) => (
            <PathDrawing
              reading={reading}
              across={room.width}
              inset={room.inset}
              split={split}
              plot={plot}
              chosen={chosen}
              say={say}
              widthOf={room.widthOf}
            />
          ),
        },
      ]}
      shaded={() => false}
      marked={marked ? (row) => places[row]?.judged?.off === true : undefined}
      card={
        chosen.showCard
          ? (row) => {
              const place = places[row];
              return place ? (
                <PlaceCard
                  title={names[row] ?? ""}
                  place={place}
                  chosen={chosen}
                  say={say}
                  withRange={!reading.even}
                />
              ) : null;
            }
          : null
      }
    />
  );
}

/** One made before looks as it did: its bullet is another drawing, with its own texts. */
export default function BulletChart(props: WidgetViewProps<ReactNode>) {
  return readOptions(props.options).form === "plain" ? (
    <PlainBullet view={props} />
  ) : (
    <Range view={props} />
  );
}

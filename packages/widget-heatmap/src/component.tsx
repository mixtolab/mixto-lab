import type { WidgetViewProps } from "@mixto/widgets";
import { useChartTheme } from "@mixto/widgets-kit/chart-theme";
import { chartPicks, pointSelection } from "@mixto/widgets-kit/control";
import { useHeight } from "@mixto/widgets-kit/measured";
import { writers as makeWriters } from "@mixto/widgets-kit/numbers";
import { EDGE_TO_EDGE, PLOT_NOTE, PlotRuler, usePlotRoom } from "@mixto/widgets-kit/plot-columns";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { SpotCard } from "./card";
import { paletteOf, scaleOf } from "./color";
import { Facts, factsOf, ScaleStrip } from "./facts";
import { layoutOf, type Spot } from "./layout";
import { HeatMap } from "./map";
import { type FactKey, readOptions } from "./options";
import { type Cell, readMap } from "./read";
import { headsOf, sayerOf } from "./say";

/** Under this width the card goes over the figures: beside a cell it would cover the map. */
const ROOMY = 480;
/** How far from the color pointed at in the scale a cell is still of that color. */
const BAND = 0.06;

const same = (a: Spot | null, b: Spot | null) => a?.x === b?.x && a?.y === b?.y;

/**
 * The heat map (ADR 0193 and 0396): a measure at the crossing of two dimensions. It says where the
 * highest and the lowest are, what each row and each column comes to, and what its color means is
 * said by whoever builds the page. What is not drawn (rows without value, repeated crossings,
 * columns and rows past the cap) is said below. States are drawn by the viewer.
 */
export default function Heatmap({
  data,
  format,
  options,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.heatmap");
  const shared = useTranslations("widgets.shared");
  const theme = useChartTheme();
  const chosen = useMemo(() => readOptions(options), [options]);
  const write = useMemo(() => makeWriters(format), [format]);
  const { environment } = format;
  const box = useRef<HTMLDivElement>(null);
  const place = useRef<HTMLDivElement>(null);
  const room = usePlotRoom(box);
  const height = useHeight(place);
  const [spot, setSpot] = useState<Spot | null>(null);
  /** It stays as it was pointed at, until somebody chooses another place. */
  const [pinned, setPinned] = useState(false);
  const [band, setBand] = useState<number | null>(null);
  const [marked, setMarked] = useState<FactKey | null>(null);
  const [told, setTold] = useState<FactKey | null>(null);

  const reading = useMemo(
    () => (data ? readMap(data.main, data.extra, chosen) : null),
    [data, chosen],
  );
  const palette = useMemo(() => paletteOf(theme), [theme]);
  const scale = useMemo(
    () => reading && scaleOf(reading, chosen, palette),
    [reading, chosen, palette],
  );
  const say = useMemo(
    () => reading && sayerOf({ reading, chosen, write, environment, t, shared }),
    [reading, chosen, write, environment, t, shared],
  );
  const parts = useMemo(() => {
    if (!reading || !scale || !say || !room) return null;
    const heads = headsOf(reading, say.columns, room, write, environment);
    const layout = layoutOf({ reading, chosen, say, heads, room, space: theme.space, height });
    return { reading, layout, scale, say, chosen, theme, padding: room.inset };
  }, [reading, chosen, scale, say, room, write, environment, theme, height]);

  // What was pointed at may not be there with other data.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is the data that empties it
  useEffect(() => {
    setSpot(null);
    setPinned(false);
  }, [reading]);
  // A finger has nowhere to leave to: touching anywhere else is what lets go of a place.
  useEffect(() => {
    if (!spot) return;
    const leave = (event: PointerEvent) => {
      if (event.target instanceof Node && place.current?.contains(event.target)) return;
      setSpot(null);
      setPinned(false);
    };
    document.addEventListener("pointerdown", leave);
    return () => document.removeEventListener("pointerdown", leave);
  }, [spot]);

  const key = told ?? marked;
  const test = useMemo(() => {
    if (!reading || !scale) return null;
    if (band !== null) {
      const near = (scale.to - scale.from) * BAND;
      return ({ value }: Cell) => Math.abs(value - band) <= near;
    }
    if (key === "past") return ({ value }: Cell) => scale.isOut(value);
    if (key === "rest") return ({ value }: Cell) => !scale.isOut(value);
    const end = key === "high" ? reading.high : key === "low" ? reading.low : null;
    return end ? ({ value }: Cell) => value === end.value : null;
  }, [reading, scale, band, key]);

  // With interactions in `select`, a cell is chosen with a click (ADR 0195 and 0205): it emits its
  // row and, as value, the value field.
  const field = data?.main.slots.value?.[0];
  const pick = chartPicks(pointSelection(interactions), () => field);
  if (!reading || !scale || !say) return null;

  const frame = (children: ReactNode) => (
    <div
      ref={box}
      // What is chosen above the map is painted a little beyond its text.
      className={`relative -mt-1 flex min-h-0 min-w-0 flex-1 flex-col gap-3 pt-1 ${EDGE_TO_EDGE}`}
    >
      <PlotRuler />
      {children}
    </div>
  );
  if (reading.cells.length === 0) {
    return frame(<p className={`${PLOT_NOTE} px-card pb-card`}>{t("nothing")}</p>);
  }
  const facts = factsOf(reading, say, scale, chosen);
  const notes = [
    reading.repeated > 0 ? t("repeated", { count: reading.repeated }) : null,
    reading.hiddenColumns > 0 ? t("hiddenColumns", { count: reading.hiddenColumns }) : null,
    reading.hiddenRows > 0 ? t("hiddenRows", { count: reading.hiddenRows }) : null,
  ].filter((note) => note !== null);
  const small = room !== null && room.width < ROOMY;
  const card =
    spot && chosen.showCard ? (
      <SpotCard spot={spot} reading={reading} say={say} chosen={chosen} />
    ) : null;
  const pointed = spot && spot.x !== null && spot.y !== null ? reading.at(spot.x, spot.y) : null;
  const label = t("label");

  return frame(
    <>
      {facts.length > 0 || chosen.showScale ? (
        <div className="flex min-w-0 flex-wrap items-end gap-x-7 gap-y-2 px-card">
          <Facts
            facts={facts}
            marked={marked}
            onMark={setMarked}
            onPoint={setTold}
            hint={t("tell")}
          />
          {chosen.showScale ? (
            <ScaleStrip scale={scale} say={say} at={pointed?.value ?? null} onBand={setBand} />
          ) : null}
        </div>
      ) : null}
      <div
        ref={place}
        className={`relative min-h-0 min-w-0 flex-1 ${parts?.layout.scrolls ? "overflow-y-auto" : ""}`}
      >
        {parts ? (
          <HeatMap
            parts={parts}
            spot={spot}
            test={test}
            picks={pick !== undefined}
            // The screen reader hears that it is chosen with a click or a tap, not with the
            // keyboard (ADR 0205).
            label={pick ? shared("pickByPointer", { chart: label }) : label}
            card={small ? null : card}
            onSpot={(next) => {
              if (!pinned && !same(next, spot)) setSpot(next);
            }}
            onPick={(next) => {
              const found =
                next && next.x !== null && next.y !== null && reading.at(next.x, next.y);
              if (pick && found) pick({ row: found.row, series: 0 });
              if (pick) return;
              setPinned(!(pinned && same(next, spot)) && next !== null);
              setSpot(next);
            }}
          />
        ) : null}
      </div>
      {notes.length > 0 ? (
        <div className="flex flex-col gap-1 px-card">
          {notes.map((note) => (
            <p key={note} className={PLOT_NOTE}>
              {note}
            </p>
          ))}
        </div>
      ) : null}
      <div aria-hidden="true" className="-mt-3 h-4 shrink-0" />
      {small && card ? (
        <div
          aria-hidden="true"
          data-heat-card=""
          className="pointer-events-none absolute inset-x-card top-0 z-10 rounded-theme border-(length:--mx-border-thin) border-border-strong bg-card px-3 py-2.5 text-caption text-card-foreground shadow-floating"
        >
          {card}
        </div>
      ) : null}
    </>,
  );
}

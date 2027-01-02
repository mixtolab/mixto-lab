import { Icon, SearchField } from "@mixto/ui";
import type { WidgetViewProps } from "@mixto/widgets";
import { useChartTheme } from "@mixto/widgets-kit/chart-theme";
import { rowSelection, searchOptions } from "@mixto/widgets-kit/control";
import { useHeight } from "@mixto/widgets-kit/measured";
import { writers as makeWriters } from "@mixto/widgets-kit/numbers";
import { EDGE_TO_EDGE, PLOT_NOTE, PlotRuler, usePlotRoom } from "@mixto/widgets-kit/plot-columns";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { aloudOf, CardAt, PointCard } from "./card";
import { dotsOf, sameAs } from "./dots";
import { type Fact, Facts, factsOf, factsOfOne } from "./facts";
import { type Box, frameOf } from "./frame";
import { GroupLine, GroupTable } from "./groups";
import { labelsOf } from "./labels";
import { GUTTER, layoutOf } from "./layout";
import { List, ListLine } from "./list";
import { readOptions } from "./options";
import { paintOf } from "./paint";
import type { Kept } from "./place";
import { exitOf, Plot, type PlotParts, SURFACE } from "./plot";
import { isLoud, loudOf, type Point, readScatter } from "./read";
import { itemsOf, usualPlace } from "./rows";
import { namesOf, sayerOf } from "./say";

/** From how many points a name is looked for by writing it. */
const MANY = 20;
/** Of those looked for, with these or fewer all have their name in the drawing. */
const NAMED = 12;
/** From this width what is known of one goes above, and not over the drawing. */
const ROOMY = 1000;
const NARROW = 400;

/** Where somebody looks at a point: what is said of it does not cover that either. */
interface Spot {
  readonly at: number;
  readonly from: "pointer" | "keys" | "row";
  readonly row: Box | null;
}

/**
 * The scatter (ADR 0193 and 0413): two measures per point. What is usual is a surface, and what goes
 * out of it has its name, its figure and its line in a list. What is not drawn (rows without one of
 * their measures, points past the cap or without a place in their axis) is said below. States are
 * drawn by the viewer.
 */
export default function Scatter({
  data,
  format,
  options,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.scatter");
  const shared = useTranslations("widgets.shared");
  const theme = useChartTheme();
  const chosen = useMemo(() => readOptions(options), [options]);
  const write = useMemo(() => makeWriters(format), [format]);
  const { locale } = format.environment;
  const box = useRef<HTMLDivElement>(null);
  const place = useRef<HTMLDivElement>(null);
  const room = usePlotRoom(box);
  const measured = useHeight(place);
  const [spot, setSpot] = useState<Spot | null>(null);
  /** It stays told apart until another one is chosen. */
  const [pinned, setPinned] = useState<number | null>(null);
  const [group, setGroup] = useState<number | null>(null);
  const [only, setOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [listed, setListed] = useState(false);
  /** How tall it was when all the groups were asked for: they do not take it from the drawing. */
  const [grown, setGrown] = useState<{ readonly from: number | null } | null>(null);

  const main = data?.main;
  const reading = useMemo(() => {
    if (!main) return null;
    const columnOf = (slot: string) =>
      main.columns.find(({ name }) => name === main.slots[slot]?.[0]);
    const columns = { label: columnOf("label"), group: columnOf("group") };
    return readScatter(main, chosen, namesOf(write, columns, t, shared));
  }, [main, chosen, write, t, shared]);
  const say = useMemo(
    () => reading && sayerOf({ reading, chosen, write, t, shared, locale }),
    [reading, chosen, write, t, shared, locale],
  );
  const loud = useMemo(() => (reading ? loudOf(reading, chosen.star) : []), [reading, chosen]);
  const paint = useMemo(() => reading && paintOf(reading, chosen, theme), [reading, chosen, theme]);
  // What was told apart may not be there with other data.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is the data that empties it
  useEffect(() => {
    setSpot(null);
    setPinned(null);
    setGroup(null);
    setOnly(false);
  }, [main]);
  // A finger has nowhere to leave to: touching anywhere else is what lets go of a point.
  const isHeld = spot !== null || pinned !== null;
  useEffect(() => {
    if (!isHeld) return;
    const leave = (event: PointerEvent) => {
      if (event.target instanceof Node && box.current?.contains(event.target)) return;
      setSpot(null);
      setPinned(null);
    };
    document.addEventListener("pointerdown", leave);
    return () => document.removeEventListener("pointerdown", leave);
  }, [isHeld]);

  const layout = useMemo(() => {
    if (!reading || !say || !room) return null;
    return layoutOf({
      reading,
      chosen,
      say,
      loud,
      room,
      space: theme.space,
      height: grown ? grown.from : measured,
      open: grown !== null,
    });
  }, [reading, chosen, say, loud, room, theme, measured, grown]);

  const found = useMemo(() => {
    if (!reading || query.trim() === "") return null;
    const names = reading.points.map(({ name, at }) => ({ value: at, label: name }));
    const matches = new Set(searchOptions(names, query, locale).map(({ value }) => value));
    return reading.points.filter(({ at }) => matches.has(at));
  }, [reading, query, locale]);

  // With interactions in `select`, a point is chosen with a click (ADR 0195 and 0205): it emits only
  // its row, and the one the page is about is told apart.
  const selection = useMemo(
    () => (main ? rowSelection(interactions, main) : null),
    [interactions, main],
  );
  const asked = useMemo(() => {
    if (!reading || !main) return [];
    const ofPage = selection
      ? reading.points.filter(({ row }) => selection.isChosen(main.rows[row] ?? []))
      : [];
    const all = pinned === null ? [] : [pinned];
    // If all of them are, there is none to tell apart.
    return ofPage.length < reading.points.length
      ? [...new Set([...all, ...ofPage.map(({ at }) => at)])]
      : all;
  }, [reading, main, selection, pinned]);

  const isLit = useMemo(() => {
    if (found) {
      const ones = new Set(found);
      return (point: Point) => ones.has(point);
    }
    if (group !== null) return (point: Point) => point.group === group;
    if (only && reading) return (point: Point) => isLoud(reading, chosen.star, point);
    return () => true;
  }, [found, group, only, reading, chosen]);

  const space = theme.space;
  const parts = useMemo((): PlotParts | null => {
    if (!reading || !say || !room || !layout || !paint || reading.points.length < 2) return null;
    const loudly = (point: Point) => isLoud(reading, chosen.star, point);
    const width = layout.aside ? room.width - layout.listWidth.units * space : room.width;
    const frame = frameOf({
      reading,
      chosen,
      say,
      width,
      height: layout.plot * space,
      inset: room.inset,
      toEdge: layout.aside,
      widthOf: room.widthOf,
    });
    const dots = dotsOf(frame, {
      size: chosen.size,
      isLoud: loudly,
      isLit,
      hueOf: paint.of,
    });
    const labels = labelsOf({
      reading,
      frame,
      chosen,
      say,
      loud,
      asked: asked[0] ?? null,
      searched: found && found.length <= NAMED ? found.map(({ at }) => at) : [],
      radius: dots.loudRadius,
      heaped: dots.heaped,
      small: layout.size === "small",
      widthOf: room.widthOf,
    });
    const { inset } = room;
    return {
      reading,
      frame,
      labels,
      dots,
      paint,
      say,
      chosen,
      theme,
      asked,
      isLit,
      isLoud: loudly,
      inset,
    };
  }, [reading, chosen, say, room, layout, paint, theme, space, loud, asked, found, isLit]);

  const isOpen = listed || found !== null;
  const items = useMemo(() => {
    if (!reading || !layout) return [];
    return itemsOf({
      reading,
      star: chosen.star,
      loud,
      // Telling apart those that go out takes none away from those that are usual.
      isLit: !found && group !== null ? isLit : () => true,
      found,
      open: listed,
      heights: {
        room: layout.aside ? layout.plot : layout.listRoom,
        row: layout.row.units,
        head: layout.head.units,
        usual: layout.usual.units,
        isTall: layout.isLong,
      },
    });
  }, [reading, layout, chosen, loud, found, group, isLit, listed]);

  if (!reading || !say || !paint) return null;
  const { points } = reading;
  const notes = [
    reading.skipped > 0 ? t("skipped", { count: reading.skipped }) : null,
    reading.unplaced > 0 ? t("unplaced", { count: reading.unplaced }) : null,
    reading.hidden > 0 ? t("hidden", { count: reading.hidden }) : null,
  ].filter((note) => note !== null);
  const noted =
    notes.length > 0 ? (
      <div className="flex flex-col gap-1 px-card pt-2">
        {notes.map((note) => (
          <p key={note} className={PLOT_NOTE}>
            {note}
          </p>
        ))}
      </div>
    ) : null;
  /**
   * What is drawn goes in the same place whether there is something or not: it is measured once, and
   * with fewer rows (a filter) there may be nothing to draw for a while.
   */
  const frame = (above: ReactNode, drawing: ReactNode) => (
    <div
      ref={box}
      // What is chosen above the drawing is painted a little beyond its text.
      className={`relative -mt-1 flex min-h-0 min-w-0 flex-1 flex-col pt-1 ${EDGE_TO_EDGE}`}
    >
      <PlotRuler />
      {above}
      <div
        ref={place}
        data-scatter-body=""
        className={`relative min-h-0 min-w-0 flex-1 ${drawing && above ? "border-t-(length:--mx-border-thin)" : ""}`}
      >
        {drawing}
      </div>
      {noted}
      {noted || points.length < 2 ? <div aria-hidden="true" className="h-4 shrink-0" /> : null}
    </div>
  );
  if (points.length === 0) {
    return frame(<p className={`${PLOT_NOTE} px-card`}>{t("nothing")}</p>, null);
  }

  const first = points[asked[0] ?? -1];
  const alone = points.length === 1 ? points[0] : undefined;
  const told = factsOf(reading, loud, say, chosen);
  // Above there is room for what is known of the one that was chosen: nothing is covered with it.
  const isAbove = !alone && !!first && told.length > 0 && (room?.width ?? 0) >= ROOMY;
  const facts: readonly Fact[] = alone
    ? factsOfOne(reading, alone, say, chosen)
    : isAbove && first
      ? factsOfOne(reading, first, say, chosen)
      : told;
  const isSmall = layout?.size === "small";
  const canSearch = chosen.showSearch && points.length > MANY;
  const searcher = (className: string) => (
    <SearchField
      label={t("search")}
      value={query}
      onChange={(event) => setQuery(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Escape") setQuery("");
      }}
      className={className}
    />
  );
  const header =
    facts.length > 0 || (canSearch && !isSmall) ? (
      <div className="flex min-w-0 flex-wrap items-end gap-x-7 gap-y-1.5 px-card pb-2">
        <Facts
          facts={facts}
          hint={t(isAbove ? "letGo" : "tell")}
          isMarked={(tells) => (tells === "out" ? only : asked.includes(tells.at))}
          onMark={(tells) => {
            if (tells === "out") {
              setOnly(!only);
              setGroup(null);
            } else setPinned(pinned === tells.at || isAbove ? null : tells.at);
          }}
        />
        {canSearch && !isSmall ? searcher("ml-auto w-40 shrink-0 self-center") : null}
      </div>
    ) : null;
  if (!parts || !layout || !room) return frame(header, null);

  const mark = spot ? (parts.frame.marks[spot.at] ?? null) : null;
  const held = mark ?? (pinned !== null && !isAbove ? (parts.frame.marks[pinned] ?? null) : null);
  const pick = (point: Point | null) => {
    if (selection) {
      if (point) selection.pick(point.row);
      return;
    }
    setPinned(point && pinned !== point.at ? point.at : null);
  };
  const look = (point: Point | null, row: Element | null) => {
    if (!point) {
      setSpot(null);
      return;
    }
    const [from, line] = [place.current?.getBoundingClientRect(), row?.getBoundingClientRect()];
    setSpot({
      at: point.at,
      from: "row",
      row:
        from && line
          ? [
              line.left - from.left,
              line.top - from.top,
              line.right - from.left,
              line.bottom - from.top,
            ]
          : null,
    });
  };
  /** Instead of the drawing: under it there is no room to go over all of them. */
  const isOver = isOpen && !layout.aside && (layout.listed || layout.folded);
  const list = (
    <List
      items={items}
      layout={layout}
      reading={reading}
      chosen={chosen}
      say={say}
      paint={paint}
      spot={spot?.at ?? null}
      asked={asked}
      open={isOpen}
      onOpen={setListed}
      onSpot={isOver ? () => undefined : look}
      onPick={(point) => {
        pick(point);
        if (!isOver) return;
        // It was looked for to see it: back in the drawing, it is the one told apart.
        setListed(false);
        setQuery("");
        if (!selection) setPinned(point.at);
      }}
    />
  );
  const less = (
    <button
      type="button"
      onClick={() => {
        setListed(false);
        setQuery("");
      }}
      className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-theme border-0 bg-transparent px-2 py-1 text-caption text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      <Icon name="close" className="size-3.5" />
      {t("close")}
    </button>
  );
  const groupProps = {
    reading,
    chosen,
    layout,
    say,
    paint,
    room,
    picked: group,
    spot: points[spot?.at ?? -1] ?? null,
    onPickGroup: (next: number | null) => {
      setGroup(next);
      setOnly(false);
    },
    onMore: () => setGrown({ from: measured }),
    onLess: () => setGrown(null),
    onSpot: look,
    onPick: pick,
  };
  const wide = parts.frame.width;
  const down = layout.plot * space;
  const quiet = isOpen ? null : usualPlace(items);
  const exit = layout.aside ? exitOf(parts) : null;
  const gutter = GUTTER.units * space;
  const label = t("label", { x: say.x.title, y: say.y.title, points: say.points(points.length) });

  return frame(
    header,
    <>
      {/* As tall as it has to be: a drawing keeps its shape, and no style is needed to say it. */}
      <svg
        aria-hidden="true"
        viewBox={`0 0 ${room.width} ${Math.max(1, layout.least * space)}`}
        className="pointer-events-none block w-full"
      />
      <div className="absolute inset-0 flex flex-col">
        <div className="relative flex min-h-0 flex-1">
          <div className="relative min-w-0 flex-1">
            <Plot
              parts={parts}
              spot={mark}
              widthOf={room.widthOf}
              label={label}
              onSpot={(point, by) => setSpot(point ? { at: point.at, from: by, row: null } : null)}
              onPick={pick}
            />
          </div>
          {layout.aside ? (
            <div
              className={`relative flex min-h-0 shrink-0 flex-col ${GUTTER.pad} ${layout.listWidth.width}`}
            >
              <div className="min-h-0 flex-1">{list}</div>
              {isOpen ? <div className="flex shrink-0 pb-1 pl-0.5">{less}</div> : null}
            </div>
          ) : null}
          {exit && quiet ? (
            <svg
              aria-hidden="true"
              data-scatter-way=""
              data-enter="column"
              data-enter-at={1}
              className="pointer-events-none absolute inset-0 block size-full overflow-visible"
            >
              <path
                d={wayOf(wide, wide + gutter, exit, [
                  (quiet[0] + 0.5) * space,
                  (quiet[1] - 0.5) * space,
                ])}
                fill={paint.normal}
                fillOpacity={SURFACE}
              />
            </svg>
          ) : null}
        </div>
        {layout.aside || !layout.listed ? null : (
          <div className="shrink-0 border-t-(length:--mx-border-thin)">{isOver ? null : list}</div>
        )}
        {layout.folded && !isOver ? (
          <ListLine
            items={items}
            reading={reading}
            chosen={chosen}
            say={say}
            paint={paint}
            onOpen={setListed}
          />
        ) : null}
        {layout.groups === "table" ? <GroupTable {...groupProps} /> : null}
        {layout.groups === "row" ? <GroupLine {...groupProps} /> : null}
      </div>
      {isOver ? (
        <div className="absolute inset-0 z-5 flex flex-col bg-card">
          <div className="flex shrink-0 items-center gap-2 px-card py-1.5">
            {canSearch ? searcher("min-w-0 flex-1") : <span className="flex-1" />}
            {less}
          </div>
          <div className="min-h-0 flex-1">{list}</div>
        </div>
      ) : null}
      {held && chosen.showCard && !isOver ? (
        <CardAt
          at={[held.x, held.y]}
          within={[0, -(place.current?.offsetTop ?? 0), room.width, measured ?? down]}
          kept={keptOf(parts, held, spot?.row ?? null)}
          narrow={room.width < NARROW}
        >
          <PointCard
            point={held.point}
            same={
              spot?.from === "pointer" ? sameAs(parts.frame, held).map(({ point }) => point) : []
            }
            reading={reading}
            say={say}
            chosen={chosen}
          />
        </CardAt>
      ) : null}
      <p aria-live="polite" className="sr-only">
        {mark && spot?.from === "keys" ? aloudOf(reading, mark.point, say, chosen) : null}
      </p>
    </>,
  );
}

/** From the edge of the drawing to the line of the list, for the surface to go on. */
function wayOf(
  from: number,
  to: number,
  [top, bottom]: readonly [number, number],
  [high, low]: readonly [number, number],
): string {
  const bend = (to - from) * 0.55;
  const [a, b] = [from + bend, to - bend];
  return `M${from} ${top}C${a} ${top} ${b} ${high} ${to} ${high}V${low}C${b} ${low} ${a} ${bottom} ${from} ${bottom}Z`;
}

/** What the card leaves to be read: the point and its name first, then those of the others. */
function keptOf(
  { labels, dots }: PlotParts,
  held: PlotParts["frame"]["marks"][number],
  row: Box | null,
): readonly Kept[] {
  const around = ({ x, y }: { x: number; y: number }, by: number): Box => [
    x - by,
    y - by,
    x + by,
    y + by,
  ];
  return [
    { box: around(held, dots.loudRadius + 5), weight: 100 },
    ...(row ? [{ box: row, weight: 20 }] : []),
    ...labels.labels.flatMap(({ mark, box }) => [
      { box, weight: mark === held ? 60 : 8 },
      { box: around(mark, 5), weight: 8 },
    ]),
  ];
}

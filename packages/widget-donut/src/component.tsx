import type { WidgetViewProps } from "@mixto/widgets";
import { CellAside } from "@mixto/widgets-kit/cell-head";
import { useChartTheme } from "@mixto/widgets-kit/chart-theme";
import { ComparisonNote } from "@mixto/widgets-kit/comparison-note";
import { pointSelection, rowSelection, SELECT_EVENT } from "@mixto/widgets-kit/control";
import { countUp, EntranceContext } from "@mixto/widgets-kit/entrance";
import { Figure } from "@mixto/widgets-kit/figure";
import { comparisonFailed } from "@mixto/widgets-kit/numbers";
import { PLOT_NOTE } from "@mixto/widgets-kit/plot-columns";
import { useTranslations } from "next-intl";
import {
  type PointerEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { centerOf } from "./center";
import type { Piece } from "./hoop";
import { HoopView, PartMark } from "./hoop-view";
import { layoutOf } from "./layout";
import { readOptions } from "./options";
import { PartCard, type Pointed } from "./parts/card";
import { planned } from "./parts/columns";
import { factsIn, StackedFacts, TitleFacts } from "./parts/fact-line";
import { type Fact, factsOf, wholeFact } from "./parts/facts";
import { inkOver, paintOf } from "./parts/paint";
import { type Order, type Part, readParts } from "./parts/reading";
import { letterClass, type Room, Ruler, useRoom } from "./parts/room";
import { sayerOf } from "./parts/say";
import { InnerTable, PartsTable } from "./parts/table";
import { partsWriters } from "./parts/writers";

/**
 * It takes the cell from one side to the other, and a little of the air under the title and at the
 * bottom. It cuts nothing: the card of what is pointed at comes out of a low cell.
 */
const FRAME =
  "relative flex min-h-0 min-w-0 flex-1 flex-col gap-1.5 in-data-mx-cell:-mx-card in-data-mx-cell:-mt-1.5 in-data-mx-cell:-mb-1";
/** In pixels: how far from the mouse the card is, and from the edges of the window. */
const FROM_MOUSE = 16;
const FROM_EDGE = 8;

/** What is pointed at, before looking for it: the marks of the drawing and of the table. */
interface Spot {
  readonly kind: "part" | "inner" | "whole";
  readonly key: string;
  readonly x: number;
  readonly y: number;
}

/** The mark under the mouse. The one that is deeper rules: a part is inside the frame. */
function spotAt({ target, clientX, clientY }: PointerEvent): Spot | null {
  const mark =
    target instanceof Element
      ? target.closest<HTMLElement | SVGElement>("[data-part],[data-inner],[data-whole]")
      : null;
  if (!mark) return null;
  const { part, inner } = mark.dataset;
  const at = { x: clientX, y: clientY };
  if (part !== undefined) return { kind: "part", key: part, ...at };
  return inner === undefined
    ? { kind: "whole", key: "", ...at }
    : { kind: "inner", key: inner, ...at };
}

/**
 * The parts of a whole (ADR 0193, 0403 and 0405): how much each one is, and what moved it. The hoop
 * says it with its shape and its table with figures; what is pointed at in one is told apart in the
 * other. What does not add up is not split: each part says how far it is from the whole. States are
 * drawn by the viewer.
 */
export default function Donut(props: WidgetViewProps<ReactNode>) {
  const box = useRef<HTMLDivElement>(null);
  const room = useRoom(box);
  return <Parts {...props} box={box} room={room} />;
}

/** Everything but how much room there is: a test says it. */
export function Parts({
  data,
  format,
  options,
  interactions,
  box,
  room,
}: WidgetViewProps<ReactNode> & {
  box?: React.RefObject<HTMLDivElement | null>;
  room: Room | null;
}) {
  const t = useTranslations("widgets.parts");
  const own = useTranslations("widgets.donut");
  const figures = useTranslations("widgets.figures");
  const shared = useTranslations("widgets.shared");
  const theme = useChartTheme();
  const chosen = useMemo(() => readOptions(options), [options]);
  const write = useMemo(() => partsWriters(format), [format]);
  const frame = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
  const [told, setTold] = useState<readonly string[]>([]);
  const [local, setLocal] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [order, setOrder] = useState<Order | null>(null);

  const reading = useMemo(() => (data ? readParts(data, write.comparable) : null), [data, write]);
  const say = useMemo(
    () => reading && sayerOf({ reading, chosen, write, t, figures, shared }),
    [reading, chosen, write, t, figures, shared],
  );
  const shadesOf = useMemo(() => paintOf(theme, chosen), [theme, chosen]);

  // With interactions in `select`, a part is chosen with a click (ADR 0195 and 0205): it emits its
  // row and, as value, the field it draws. What the page shows today is the chosen one.
  const main = data?.main;
  const field = main?.slots.value?.[0];
  const selection = pointSelection(interactions);
  const rows = main ? rowSelection(interactions, main) : null;
  const onPage = reading?.parts.find(
    ({ row }) => row !== null && rows?.isChosen(main?.rows[row] ?? []),
  );
  const held = reading?.parts.find(({ key }) => key === local);
  // What is chosen is said by the page, when it keeps it; what only opens something keeps nothing.
  const kept = Object.keys(interactions?.events[SELECT_EVENT]?.fields ?? {}).length > 0;
  const now = (kept ? onPage : held) ?? null;

  const layout = useMemo(() => {
    if (!reading || !say || !room) return null;
    const lines = [...reading.parts, ...reading.below, reading.rest, reading.gone].filter(
      (part) => part !== null,
    );
    return layoutOf({
      reading,
      chosen,
      say,
      room,
      unit: theme.space,
      choices: planned(chosen.columns, lines, say, room.letters, theme.space),
      order: order ?? chosen.order,
      open,
      chosenPart: now?.key ?? null,
    });
  }, [reading, chosen, say, room, theme, order, open, now]);

  // It is measured before it is drawn, so the cell began without it: its lines arrive with the rest.
  const entrance = useContext(EntranceContext);
  const isDrawn = layout !== null;
  useLayoutEffect(() => {
    if (isDrawn && frame.current) entrance?.late(frame.current);
  }, [isDrawn, entrance]);

  // What was pointed at may not be there with other data.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is the data that empties it
  useEffect(() => {
    setSpot(null);
    setTold([]);
    setMarked(null);
  }, [reading]);
  // A finger has nowhere to leave to: touching anywhere else is what lets go of it.
  useEffect(() => {
    if (!spot) return;
    const leave = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && frame.current?.contains(event.target)) return;
      setSpot(null);
    };
    document.addEventListener("pointerdown", leave);
    return () => document.removeEventListener("pointerdown", leave);
  }, [spot]);

  // Beside the mouse, and never out of the window. No `style` goes in what the server sends: the
  // policy of the app would block it.
  const place = useCallback(
    (card: HTMLDivElement | null) => {
      const from = frame.current?.getBoundingClientRect();
      if (!card || !spot || !from) return;
      const { offsetWidth: wide, offsetHeight: tall } = card;
      const right = spot.x + FROM_MOUSE;
      const left =
        right + wide > window.innerWidth - FROM_EDGE ? spot.x - FROM_MOUSE - wide : right;
      const top = Math.min(spot.y + FROM_MOUSE, window.innerHeight - tall - FROM_EDGE);
      card.style.left = `${Math.max(FROM_EDGE, left) - from.left}px`;
      card.style.top = `${Math.max(FROM_EDGE, top) - from.top}px`;
    },
    [spot],
  );

  if (!reading || !say || !main) return null;
  const isEmpty = reading.parts.length === 0 && !reading.rest && reading.below.length === 0;
  const notes = comparisonFailed(main) ? (
    <ComparisonNote result={main} write={write} t={shared} className="px-card" />
  ) : reading.pending && reading.compares ? (
    <p className={`${PLOT_NOTE} px-card`}>{figures("open")}</p>
  ) : null;
  if (isEmpty) {
    return (
      <div className={FRAME}>
        <p className={`${PLOT_NOTE} px-card`}>{t("nothing")}</p>
      </div>
    );
  }

  const drawn = chosen.says === "change" ? (reading.compares ? "change" : "half") : chosen.says;
  const pieces = new Map(layout?.hoop.pieces.map((piece) => [piece.part.key, piece]));
  const shownAs = (key: string) => (layout?.hidden.some((part) => part.key === key) ? "rest" : key);
  const pick = (part: Part) => {
    if (part.kind === "rest") {
      if (layout && layout.hidden.length > 0) setOpen(true);
      return;
    }
    if (part.kind === "gone") return;
    if (selection && part.row !== null) selection.pick(part.row, field);
    setLocal((before) => (before === part.key ? null : part.key));
  };
  const share = now ? say.shareOf(now) : null;
  const middle = {
    label: now ? say.name(now) : say.total,
    figure: now ? say.value(now.now) : say.whole(reading.whole.now),
    foot: now
      ? share === null
        ? ""
        : say.share(share)
      : (say.changed(reading.whole, chosen.totalChange, true) ?? ""),
  };
  const isKnown = (now ?? reading.whole).now.value !== null && chosen.showTotal;
  const center =
    isKnown && layout && room
      ? centerOf(middle, layout.hoop.hole, layout.hoop.form === "half", room.letters)
      : null;
  const tone = now ? "quiet" : say.change(reading.whole, true).tone;
  // With no room in the middle, the whole is the first thing that is said.
  const total = chosen.showTotal && center === null ? wholeFact(reading, say, chosen) : null;
  const facts = [...(total ? [total] : []), ...factsOf(reading, say, chosen, drawn)].map(
    (fact) => ({
      ...fact,
      parts: [...new Set(fact.parts.map(shownAs))],
    }),
  );
  const partOf = (key: string | undefined) =>
    [...(layout?.shown ?? []), ...reading.parts, ...reading.below].find((one) => one.key === key);
  const fallback = reading.parts[0];
  const factShades = (fact: Fact) => {
    const part = partOf(fact.parts[0]) ?? fallback;
    return part
      ? shadesOf(part)
      : { full: theme.text, soft: theme.text, strong: theme.text, pale: theme.text };
  };
  const onFact = (fact: Fact) => {
    const [only, ...others] = fact.parts;
    const part = others.length === 0 ? partOf(only) : undefined;
    if (part?.kind === "part" && reading.parts.includes(part)) pick(part);
    else setMarked((before) => (before === fact.key ? null : fact.key));
  };

  const pointed = ((): Pointed | null => {
    if (!spot) return null;
    if (spot.kind === "whole") return { kind: "whole" };
    if (spot.kind === "part") {
      const part = partOf(spot.key);
      return part ? { kind: "part", part } : null;
    }
    const inner = reading.inner.find(({ key }) => key === spot.key);
    return inner
      ? { kind: "inner", inner, part: reading.parts.find(({ key }) => key === inner.of) }
      : null;
  })();
  const lit = new Set([
    ...told,
    ...(facts.find(({ key }) => key === marked)?.parts ?? []),
    ...(pointed?.kind === "part" ? [pointed.part.key] : []),
    ...(pointed?.kind === "inner" ? [shownAs(pointed.inner.of)] : []),
  ]);
  const follow = (event: PointerEvent<HTMLDivElement>) => {
    const { target } = event;
    const fact =
      target instanceof Element ? target.closest<HTMLElement>("[data-fact]")?.dataset.fact : null;
    setTold(facts.find(({ key }) => key === fact)?.parts ?? []);
    setSpot(spotAt(event));
  };

  // The title is another part of the page: what is said in it listens on its own.
  const title = (
    <CellAside>
      {room && layout && layout.factsAt === "title" ? (
        <div className="min-w-0" onPointerMove={follow} onPointerLeave={() => setTold([])}>
          <TitleFacts
            facts={facts}
            letters={room.letters}
            shadesOf={factShades}
            onFact={onFact}
            marked={marked}
          />
        </div>
      ) : null}
    </CellAside>
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: what is chosen in it is a button
    <div
      ref={frame}
      className={FRAME}
      onPointerMove={(event) => {
        if (event.pointerType !== "touch") follow(event);
      }}
      onPointerDown={(event) => {
        if (event.pointerType === "touch") follow(event);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "touch") return;
        setSpot(null);
        setTold([]);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") setLocal(null);
      }}
    >
      {title}
      {notes}
      <div ref={box} className="relative min-h-20 min-w-0 flex-1">
        <Ruler />
        {layout ? drawing(layout) : null}
      </div>
      {pointed && chosen.showCard ? (
        <div
          ref={place}
          aria-hidden="true"
          data-parts-card=""
          className="pointer-events-none absolute z-10 w-max min-w-44 max-w-72 rounded-theme border-(length:--mx-border-thin) border-border-strong bg-card px-3 py-2.5 text-caption text-card-foreground shadow-floating"
        >
          <PartCard pointed={pointed} reading={reading} say={say} chosen={chosen} />
        </div>
      ) : null}
    </div>
  );

  function drawing(found: NonNullable<typeof layout>): ReactNode {
    if (!reading || !say) return null;
    const { mode, hoop, columns, shown, hidden, first, row, headed, inner, scrolls } = found;
    const { factsAt, factsFit } = found;
    const stacked = { shadesOf: factShades, onFact, marked };
    const narrow = room ? factsIn(facts, hoop.width, room.letters) : [];
    const half = hoop.form === "half";
    const placeOf = (part: Part) => pieces.get(part.key)?.at ?? 1;
    const mark = (part: Part) => (
      <PartMark
        piece={pieces.get(part.key)}
        shades={shadesOf(part)}
        mark={chosen.mark}
        half={half}
      />
    );
    const innerLines =
      inner.length === 0
        ? null
        : {
            title:
              chosen.withinName || say.t(innerTitle(), { name: now ? say.name(now) : say.within }),
            lines: inner,
            partOf: ({ of }: { of: string }) => partOf(shownAs(of)),
            says: found.says,
          };
    const table = (lines: readonly Part[], isFirst: boolean) => (
      <PartsTable
        label={own(reading.adds ? "label" : "labelApart")}
        lines={lines}
        below={isFirst ? reading.below : []}
        columns={columns}
        row={row}
        headed={headed}
        say={say}
        placeOf={placeOf}
        mark={mark}
        sorting={{ order: order ?? chosen.order, onSort: setOrder }}
        told={lit}
        chosen={now?.key ?? null}
        onPick={pick}
        rest={
          hidden.length > 0 || open ? { open, onToggle: () => setOpen((before) => !before) } : null
        }
        inner={isFirst && found.innerAt === "below" ? innerLines : null}
        wide={mode === "over"}
        scrolls={scrolls}
      />
    );
    return (
      <div
        className={`absolute inset-0 grid min-h-0 min-w-0 ${SPLITS[mode]} ${factsAt === "under" ? "items-start" : mode === "wide" ? "" : "items-center"}`}
      >
        <div
          className={`min-w-0 justify-self-center ${factsAt === "under" ? "" : "self-center"} ${mode === "over" && factsAt !== "beside" ? "col-span-full pr-card" : ""}`}
        >
          <div className="relative">
            <HoopView
              hoop={hoop}
              shadesOf={shadesOf}
              surface={theme.background}
              inkOver={inkOver(theme)}
              label={own(reading.adds ? "label" : "labelApart")}
              writes={
                chosen.showShares
                  ? (part) => {
                      const part100 = say.shareOf(part);
                      return part100 === null ? say.value(part.now) : say.share(part100);
                    }
                  : null
              }
              halves={drawn === "half" && reading.adds && reading.parts.length > 1}
              full={chosen.says === "none" && chosen.strength === "full"}
              told={lit}
              chosen={now?.key ?? null}
              onPick={pick}
            />
            {center === null ? null : (
              <div
                className={`pointer-events-none absolute inset-0 flex flex-col items-center text-center whitespace-nowrap ${half ? "justify-end" : "justify-center"}`}
              >
                {center.label ? (
                  <span className="text-caption text-muted-foreground">{middle.label}</span>
                ) : null}
                <Figure
                  text={middle.figure}
                  size={letterClass(center.letter)}
                  count={
                    now
                      ? undefined
                      : countUp(reading.whole.now.raw, (raw) => say.whole({ raw, value: null }))
                  }
                  wholeUnit
                />
                {center.foot && middle.foot !== "" ? (
                  <span className={`numeric text-caption ${TONES[tone]}`}>{middle.foot}</span>
                ) : null}
              </div>
            )}
          </div>
          {/* As wide as the hoop over it: what does not fit leaves the name of the part. */}
          {factsAt === "under" ? (
            <div className="mt-2.5 w-0 min-w-full">
              <StackedFacts {...stacked} facts={narrow.slice(0, factsFit)} />
            </div>
          ) : null}
        </div>
        {factsAt === "beside" ? (
          <div className="min-w-0 self-center pr-card">
            <StackedFacts {...stacked} facts={facts.slice(0, factsFit)} />
          </div>
        ) : null}
        {mode === "alone" ? null : table(shown.slice(0, first), true)}
        {first < shown.length ? table(shown.slice(first), false) : null}
        {found.innerAt === "beside" && innerLines ? (
          <InnerTable
            inner={innerLines}
            columns={columns}
            row={row}
            say={say}
            mark={mark}
            placeOf={placeOf}
          />
        ) : null}
      </div>
    );

    function innerTitle() {
      if (now) return "inside" as const;
      const changes = reading?.compares && chosen.withinOrder === "change";
      if (say?.within === "") return changes ? ("changes" as const) : ("largestOnes" as const);
      return changes ? ("changesBy" as const) : ("largestBy" as const);
    }
  }
}

const TONES = {
  up: "text-trend-up",
  down: "text-trend-down",
  quiet: "text-muted-foreground",
  plain: "text-foreground",
} as const;
/** How the hoop and its table share the cell. */
const SPLITS = {
  alone: "grid-cols-1 px-card",
  tight: "grid-cols-[auto_minmax(0,1fr)] gap-x-3.5 pl-card",
  beside: "grid-cols-[auto_minmax(0,1fr)] gap-x-3.5 pl-card",
  wide: "grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)] items-start gap-x-5 pl-card",
  over: "grid-cols-[auto_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] gap-x-3.5 gap-y-2 pl-card [&>:last-child]:col-span-full [&>:last-child]:-ml-card [&>:last-child]:self-start",
} as const;

export type { Piece };

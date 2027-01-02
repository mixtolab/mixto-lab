/**
 * What happens when somebody looks at some parts, whatever they are drawn as: what is pointed at and
 * its card, what is chosen, what is told apart and what is said over them. Each widget draws its
 * shape and its list with the marks of `spotAt`, and everything here follows from them.
 */
import type { WidgetData, WidgetFormat, WidgetInteractions, WidgetResult } from "@mixto/widgets";
import {
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { CellAside } from "../cell-head";
import { useChartTheme } from "../chart-theme";
import { ComparisonNote } from "../comparison-note";
import { pointSelection, rowSelection, SELECT_EVENT } from "../control";
import { EntranceContext } from "../entrance";
import { comparisonFailed } from "../numbers";
import { PLOT_NOTE } from "../plot-columns";
import { BesideMouse, type Point } from "./beside";
import { PartCard, type Pointed } from "./card";
import { TitleFacts } from "./fact-line";
import type { Fact } from "./facts";
import type { PartsOptions } from "./options";
import { paintOf, type Shades } from "./paint";
import { type Part, type Reading, readParts } from "./reading";
import { type Room, Ruler } from "./room";
import { type PartsWords, type Sayer, sayerOf } from "./say";
import { partsWriters } from "./writers";

/**
 * It takes the cell from one side to the other, and a little of the air under the title and at the
 * bottom. It cuts nothing: the card of what is pointed at comes out of a low cell.
 */
const FRAME =
  "relative flex min-h-0 min-w-0 flex-1 flex-col gap-1.5 in-data-mx-cell:-mx-card in-data-mx-cell:-mt-1.5 in-data-mx-cell:-mb-1";

/** What is pointed at, before looking for it: the marks of the drawing and of the list. */
interface Spot {
  readonly kind: "part" | "inner" | "whole";
  readonly key: string;
  readonly at: Point;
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
  if (part !== undefined) return { kind: "part", key: part, at };
  return inner === undefined ? { kind: "whole", key: "", at } : { kind: "inner", key: inner, at };
}

/** Where a row of the parts is in the result the page gave, and the field it draws. */
export interface Source {
  readonly row: number;
  readonly field: string | undefined;
}

/**
 * The parts of some data, how they are said and what a person did with them. `sourceOf`: of which row
 * of `main` each one is, when what is read is not `main` itself.
 */
export function useParts({
  data,
  main,
  format,
  interactions,
  chosen,
  words: { t, figures, shared },
  sourceOf,
}: {
  data: WidgetData | null | undefined;
  main: WidgetResult | undefined;
  format: WidgetFormat;
  interactions: WidgetInteractions | undefined;
  chosen: PartsOptions;
  words: PartsWords;
  sourceOf?: ((row: number) => Source) | undefined;
}) {
  const theme = useChartTheme();
  const write = useMemo(() => partsWriters(format), [format]);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
  const [told, setTold] = useState<readonly string[]>([]);
  const [local, setLocal] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const reading = useMemo(() => (data ? readParts(data, write.comparable) : null), [data, write]);
  const say = useMemo(
    () => reading && sayerOf({ reading, chosen, write, t, figures, shared }),
    [reading, chosen, write, t, figures, shared],
  );
  const shadesOf = useMemo(() => paintOf(theme, chosen), [theme, chosen]);

  // With interactions in `select`, a part is chosen with a click (ADR 0195 and 0205): it emits its
  // row and, as value, the field it draws. What the page shows today is the chosen one.
  const selection = pointSelection(interactions);
  const rows = main ? rowSelection(interactions, main) : null;
  const at = (row: number): Source => sourceOf?.(row) ?? { row, field: main?.slots.value?.[0] };
  const onPage = reading?.parts.filter(
    ({ row }) => row !== null && rows?.isChosen(main?.rows[at(row).row] ?? []),
  );
  const isLocal = ({ key }: Part) => key === local;
  // What is chosen is said by the page, when it keeps it; what only opens something keeps nothing.
  const kept = Object.keys(interactions?.events[SELECT_EVENT]?.fields ?? {}).length > 0;
  // When the page keeps several, or they all are of one row, it is the one that was touched.
  const choices = kept ? onPage : reading?.parts;
  const now = (kept && choices?.length === 1 ? choices[0] : choices?.find(isLocal)) ?? null;

  // What was pointed at may not be there with other data.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is the data that empties it
  useEffect(() => {
    setSpot(null);
    setTold([]);
    setMarked(null);
  }, [reading]);

  return {
    main,
    theme,
    write,
    reading,
    say,
    shadesOf,
    figures,
    shared,
    /** The part that is chosen, here or in the page. */
    now,
    open,
    setOpen,
    spot,
    setSpot,
    marked,
    setMarked,
    setTold,
    told,
    /** What was touched here, when the page does not keep it. */
    local,
    /** The page keeps what is chosen, and it says it. */
    kept,
    isOnPage: (row: number): boolean => rows?.isChosen(main?.rows[at(row).row] ?? []) ?? false,
    /** A row is chosen, or nobody listens. */
    emit: (row: number) => {
      const { row: own, field } = at(row);
      selection?.pick(own, field);
    },
    hold: (key: string) => setLocal((before) => (before === key ? null : key)),
    letGo: () => setLocal(null),
  };
}
export type Held = ReturnType<typeof useParts>;
/** With data and with something to say: what is drawn starts here. */
export type HeldParts = Held & {
  readonly reading: Reading;
  readonly say: Sayer;
  readonly main: WidgetResult;
};
export const isHeld = (held: Held): held is HeldParts =>
  held.reading !== null && held.say !== null && held.main !== undefined;

export interface Seen {
  readonly facts: readonly Fact[];
  /** The parts that are told apart: pointed at, or what is said is about them. */
  readonly lit: ReadonlySet<string>;
  readonly pointed: Pointed | null;
  /** The part of a key, also when it is one of those that were gathered. */
  readonly partOf: (key: string | undefined) => Part | undefined;
  /** The one that is drawn for it: what was gathered is in the rest. */
  readonly shownAs: (key: string) => string;
  readonly pick: (part: Part) => void;
  readonly onFact: (fact: Fact) => void;
  /** The colors of the part a fact is about. */
  readonly factShades: (fact: Fact) => Shades;
}

/** What is known once it is laid out: which parts are drawn, and which ones were gathered. */
export function seeParts(
  held: HeldParts,
  {
    shown,
    hidden,
    facts: said,
  }: { shown: readonly Part[]; hidden: readonly Part[]; facts: readonly Fact[] },
): Seen {
  const { reading, theme, spot, told, marked, setMarked, setOpen, hold, emit, shadesOf } = held;
  const shownAs = (key: string) => (hidden.some((part) => part.key === key) ? "rest" : key);
  const partOf = (key: string | undefined) =>
    [...shown, ...reading.parts, ...reading.below].find((one) => one.key === key);
  const pick = (part: Part) => {
    if (part.kind === "rest") {
      if (hidden.length > 0) setOpen(true);
      return;
    }
    if (part.kind === "gone") return;
    if (part.row !== null) emit(part.row);
    hold(part.key);
  };
  const facts = said.map((fact) => ({
    ...fact,
    parts: [...new Set(fact.parts.map(shownAs))],
  }));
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
  const { text } = theme;
  const ink: Shades = { full: text, soft: text, strong: text, pale: text, faint: text };
  const [fallback] = reading.parts;
  return {
    facts,
    pointed,
    partOf,
    shownAs,
    pick,
    lit: new Set([
      ...told,
      ...(facts.find(({ key }) => key === marked)?.parts ?? []),
      ...(pointed?.kind === "part" ? [pointed.part.key] : []),
      ...(pointed?.kind === "inner" ? [shownAs(pointed.inner.of)] : []),
    ]),
    onFact: (fact) => {
      const [only, ...others] = fact.parts;
      const part = others.length === 0 ? partOf(only) : undefined;
      if (part?.kind === "part" && reading.parts.includes(part)) pick(part);
      else setMarked((before) => (before === fact.key ? null : fact.key));
    },
    factShades: (fact) => {
      const part = partOf(fact.parts[0]) ?? fallback;
      return part ? shadesOf(part) : ink;
    },
  };
}

/** The box of some parts: what is said in the title, what is drawn and the card of what is pointed at. */
export function PartsFrame({
  held,
  seen,
  box,
  room,
  chosen,
  titled,
  isDrawn,
  card,
  children,
}: {
  held: HeldParts;
  seen: Seen;
  /** The box that is measured. */
  box: RefObject<HTMLDivElement | null> | undefined;
  room: Room | null;
  chosen: PartsOptions;
  /** What is said goes in the line of the title, and not beside the drawing. */
  titled: boolean;
  isDrawn: boolean;
  /** What is said of what is pointed at, when it is not what is said of any part. */
  card?: ((pointed: Pointed) => ReactNode) | undefined;
  children: ReactNode;
}) {
  const { reading, say, spot, setSpot, setTold, marked, letGo } = held;
  const { facts, pointed, onFact, factShades } = seen;
  const frame = useRef<HTMLDivElement>(null);

  // It is measured before it is drawn, so the cell began without it: its lines arrive with the rest.
  const entrance = useContext(EntranceContext);
  useLayoutEffect(() => {
    if (isDrawn && frame.current) entrance?.late(frame.current);
  }, [isDrawn, entrance]);

  // A finger has nowhere to leave to: touching anywhere else is what lets go of it.
  useEffect(() => {
    if (!spot) return;
    const leave = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && frame.current?.contains(event.target)) return;
      setSpot(null);
    };
    document.addEventListener("pointerdown", leave);
    return () => document.removeEventListener("pointerdown", leave);
  }, [spot, setSpot]);

  const follow = (event: PointerEvent<HTMLDivElement>) => {
    const { target } = event;
    const fact =
      target instanceof Element ? target.closest<HTMLElement>("[data-fact]")?.dataset.fact : null;
    setTold(facts.find(({ key }) => key === fact)?.parts ?? []);
    setSpot(spotAt(event));
  };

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
        if (event.key === "Escape") letGo();
      }}
    >
      {/* The title is another part of the page: what is said in it listens on its own. */}
      <CellAside>
        {room && isDrawn && titled ? (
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
      <PartsNote held={held} />
      <div ref={box} className="relative min-h-20 min-w-0 flex-1">
        <Ruler />
        {isDrawn ? children : null}
      </div>
      {spot && pointed && chosen.showCard ? (
        <BesideMouse at={spot.at}>
          {card?.(pointed) ?? (
            <PartCard pointed={pointed} reading={reading} say={say} chosen={chosen} />
          )}
        </BesideMouse>
      ) : null}
    </div>
  );
}

/** Why it could not be compared, or that the period is not over yet. */
function PartsNote({ held: { reading, main, write, figures, shared } }: { held: HeldParts }) {
  if (comparisonFailed(main)) {
    return <ComparisonNote result={main} write={write} t={shared} className="px-card" />;
  }
  return reading.pending && reading.compares ? (
    <p className={`${PLOT_NOTE} px-card`}>{figures("open")}</p>
  ) : null;
}

/** There is nothing to draw, and why. */
export const PartsMessage = ({ children }: { children: ReactNode }) => (
  <div className={FRAME}>
    <p className={`${PLOT_NOTE} px-card`}>{children}</p>
  </div>
);

/** Whether some parts have anything to draw or to say. */
export const isEmpty = ({ parts, rest, below }: Reading): boolean =>
  parts.length === 0 && !rest && below.length === 0;

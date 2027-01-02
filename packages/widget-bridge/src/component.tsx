import type { WidgetViewProps } from "@mixto/widgets";
import { CellAside, CellBeside, useTitled } from "@mixto/widgets-kit/cell-head";
import { notCompared } from "@mixto/widgets-kit/comparison-note";
import { pointSelection } from "@mixto/widgets-kit/control";
import { comparisonFailed } from "@mixto/widgets-kit/numbers";
import { type Room, useRoom } from "@mixto/widgets-kit/parts/room";
import {
  type HeldParts,
  isHeld,
  PartsFrame,
  PartsMessage,
  type Seen,
  seeParts,
  useParts,
} from "@mixto/widgets-kit/parts/view";
import { useTranslations } from "next-intl";
import { type ReactNode, type RefObject, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BridgeCard } from "./card";
import { type Drawn, picks } from "./drawn";
import { Came, headRoom, Sums, sumsOf } from "./head";
import { layoutBridge, leastTall, opensWith } from "./layout";
import { LyingView } from "./lying-view";
import { type BridgeOptions, readOptions } from "./options";
import { paintsOf, type Way } from "./paint";
import { isDated, type Path, pathOf } from "./path";
import { bridgeSayer, isStep, type Line } from "./say";
import { StandingView } from "./standing-view";

/** Which causes are open, and whether what was gathered is seen. */
export interface Opened {
  readonly all: boolean;
  readonly inside: ReadonlySet<string>;
}
const CLOSED: Opened = { all: false, inside: new Set() };

/**
 * The bridge (ADR 0443): what took a figure from what it was to what it is, cause by cause; or, with
 * nothing to compare with, what some steps add up to. States are drawn by the viewer.
 */
export default function Bridge(view: WidgetViewProps<ReactNode>) {
  const box = useRef<HTMLDivElement>(null);
  const room = useRoom(box);
  return <Bridged view={view} box={box} room={room} />;
}

/** Everything but how much room there is and what is open when it starts: a test says both. */
export function Bridged({
  view: { data, format, options, interactions },
  box,
  room,
  starts = CLOSED,
}: {
  view: WidgetViewProps<ReactNode>;
  box?: RefObject<HTMLDivElement | null>;
  room: Room | null;
  starts?: Opened;
}) {
  const t = useTranslations("widgets.parts");
  const own = useTranslations("widgets.bridge");
  const figures = useTranslations("widgets.figures");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const held = useParts({
    data,
    main: data?.main,
    format,
    interactions,
    chosen,
    words: { t, figures, shared },
  });
  if (!isHeld(held)) return null;
  const { reading, main, say } = held;
  // It was asked to be compared: without it, what each one is would pass for what it moved.
  if (comparisonFailed(main)) return <PartsMessage>{notCompared(main, shared)}</PartsMessage>;
  const isAsked = main.comparison !== undefined;
  if (!reading.adds) return <PartsMessage>{own("notAdded")}</PartsMessage>;
  const nameOf = isDated(reading)
    ? ({ name }: { readonly name: unknown }) => String(name)
    : say.name;
  const pathWith = (limit: number | null) =>
    pathOf(reading, { order: chosen.order, limit, subtotals: chosen.subtotals, nameOf });
  const path = pathWith(null);
  if (path.steps.length === 0) return <PartsMessage>{own("nothing")}</PartsMessage>;
  if (isAsked && (!reading.compares || reading.arrived.whole.before.value === null)) {
    return <PartsMessage>{own("noBefore")}</PartsMessage>;
  }
  return (
    <Drawing
      held={held}
      box={box}
      room={room}
      chosen={chosen}
      path={path}
      pathWith={pathWith}
      listens={pointSelection(interactions) !== null}
      starts={starts}
    />
  );
}

function Drawing({
  held,
  box,
  room,
  chosen,
  path,
  pathWith,
  listens,
  starts,
}: {
  held: HeldParts;
  box: RefObject<HTMLDivElement | null> | undefined;
  room: Room | null;
  chosen: BridgeOptions;
  path: Path;
  pathWith: (limit: number | null) => Path;
  /** The page does something with what is chosen. */
  listens: boolean;
  starts: Opened;
}) {
  const own = useTranslations("widgets.bridge");
  const shared = useTranslations("widgets.shared");
  const { reading, theme, write, spot, setSpot, kept, local, isOnPage, emit, hold } = held;
  const titled = useTitled();
  const [opened, setOpened] = useState<Opened>(starts);
  const [side, setSide] = useState<Way | null>(null);
  const body = useRef<HTMLDivElement>(null);
  // What was pressed may not be there after opening it: who uses the keyboard goes on from its place.
  const landing = useRef(-1);
  useLayoutEffect(() => {
    const place = landing.current;
    landing.current = -1;
    const all = picks(body.current);
    if (place >= 0 && !all.some((one) => one === document.activeElement)) {
      all[Math.min(place, all.length - 1)]?.focus({ preventScroll: true });
    }
  });

  const say = bridgeSayer({ reading, path, chosen, of: held.say, write, t: own });
  const head = room ? headRoom(path, say, chosen, room) : { units: 0, two: false };
  const unit = theme.space;
  // With very few lines left, the title says it and the causes take its place.
  const isLow =
    titled && room !== null && room.height < head.units * unit + leastTall(chosen, unit);
  const over = isLow ? 0 : head.units * unit;
  const layout = room
    ? layoutBridge({
        reading,
        chosen,
        say,
        pathWith,
        room: { ...room, height: room.height - over },
        unit,
        open: opened.all,
        inside: opened.inside,
      })
    : null;

  const canOpen = opensWith(chosen);
  const paints = paintsOf(theme, chosen, reading.pending && !chosen.judgeOpenPeriod);
  const { value } = say.total;
  const net = value === 0 ? theme.text : paints[value < 0 ? "down" : "up"].full;
  const shown: readonly Line[] =
    layout === null
      ? []
      : layout.kind === "standing"
        ? layout.steps
        : layout.rows.flatMap((row): readonly Line[] =>
            row.kind === "step" ? [row.step] : row.kind === "inside" ? [row.one] : [],
          );
  const pointed =
    spot === null
      ? undefined
      : shown.find((line) => line.key === spot.key && (spot.kind === "inner") === !isStep(line));

  const insideOf = (key: string) => reading.arrived.inner.filter(({ of }) => of === key);
  const isWhole = (key: string, row: number | null): boolean => {
    const inner = insideOf(key);
    return inner.length > 0
      ? inner.every((one) => isOnPage(one.row))
      : row !== null && isOnPage(row);
  };
  const isChosen = (line: Line): boolean => {
    if (!kept) return line.key === local;
    if (!isStep(line)) {
      // Of a part that is chosen whole, each thing inside it is too: saying it once is enough.
      return line.one !== null && isOnPage(line.one.row) && !isWhole(line.one.of, null);
    }
    return line.kind === "cause" && isWhole(line.part.key, line.part.row);
  };
  const change = (next: (before: Opened) => Opened) => {
    const { activeElement: at } = document;
    const isPick = at instanceof HTMLElement || at instanceof SVGElement;
    landing.current = isPick ? picks(body.current).indexOf(at) : -1;
    setSpot(null);
    setOpened(next);
  };
  const drawn: Drawn = {
    say,
    path,
    chosen,
    theme,
    paints,
    net,
    side,
    label: own(path.compares ? "label" : "labelSteps"),
    isTold: (line) => line === pointed,
    isChosen,
    canOpen,
    onPick: (line) => {
      const row = isStep(line)
        ? line.kind === "cause"
          ? line.part.row
          : null
        : (line.one?.row ?? null);
      // With nobody to tell it to, touching a cause is asking what is in it.
      if (!listens && isStep(line) && canOpen(line)) return drawn.onOpen(line);
      if (row === null) return;
      emit(row);
      hold(line.key);
    },
    onOpen: (step) =>
      change((before) => {
        if (step.kind !== "cause") return { ...before, all: true };
        const inside = new Set(before.inside);
        if (!inside.delete(step.key)) inside.add(step.key);
        return { ...before, inside };
      }),
    onFewer: () => change((before) => ({ ...before, all: false })),
  };

  const seen = seeParts(held, { shown: [], hidden: [], facts: [] });
  const about: Seen = { ...seen, pointed: pointed ? { kind: "whole" } : null };
  const sums = chosen.showSums ? sumsOf(path, say) : [];
  const versus = path.compares && held.say.before !== "" ? held.say.before : null;
  return (
    <PartsFrame
      held={held}
      seen={about}
      box={box}
      room={room}
      chosen={chosen}
      titled={false}
      isDrawn={layout !== null}
      card={() =>
        pointed ? <BridgeCard line={pointed} path={path} say={say} chosen={chosen} /> : null
      }
    >
      {layout && room ? (
        <div ref={body} className="absolute inset-0 flex min-h-0 min-w-0 flex-col">
          {isLow ? (
            <CellBeside>
              <Came say={say} chosen={chosen} compares={path.compares} small />
            </CellBeside>
          ) : null}
          {titled && versus !== null ? (
            <CellAside>
              <span className="text-caption text-muted-foreground">
                {shared("versus", { value: versus })}
              </span>
            </CellAside>
          ) : null}
          {over === 0 ? null : (
            <div
              data-head=""
              className={`flex shrink-0 px-card ${head.two ? "h-14 flex-col" : `${head.units === 6 ? "h-6" : "h-8"} items-start gap-4`}`}
            >
              <Came say={say} chosen={chosen} compares={path.compares} />
              {sums.length === 0 ? null : (
                <div className={head.two ? "" : "ml-auto pt-1"}>
                  <Sums sums={sums} paints={paints} side={side} onSide={setSide} />
                </div>
              )}
            </div>
          )}
          <div className="relative min-h-0 min-w-0 flex-1">
            {layout.kind === "standing" ? (
              <StandingView drawn={drawn} layout={layout} room={room} />
            ) : (
              <LyingView drawn={drawn} layout={layout} room={room} />
            )}
          </div>
        </div>
      ) : null}
    </PartsFrame>
  );
}

import type { WidgetViewProps } from "@mixto/widgets";
import { countUp } from "@mixto/widgets-kit/entrance";
import { Figure } from "@mixto/widgets-kit/figure";
import { planned } from "@mixto/widgets-kit/parts/columns";
import { factsIn, StackedFacts } from "@mixto/widgets-kit/parts/fact-line";
import { factsOf, wholeFact } from "@mixto/widgets-kit/parts/facts";
import { inkOver } from "@mixto/widgets-kit/parts/paint";
import type { Order, Part } from "@mixto/widgets-kit/parts/reading";
import { letterClass, type Room, useRoom } from "@mixto/widgets-kit/parts/room";
import { InnerTable, PartsTable } from "@mixto/widgets-kit/parts/table";
import {
  isEmpty,
  isHeld,
  PartsFrame,
  PartsMessage,
  seeParts,
  useParts,
} from "@mixto/widgets-kit/parts/view";
import { useTranslations } from "next-intl";
import { type ReactNode, type RefObject, useMemo, useRef, useState } from "react";
import { centerOf } from "./center";
import type { Piece } from "./hoop";
import { HoopView, PartMark } from "./hoop-view";
import { layoutOf } from "./layout";
import { readOptions } from "./options";

/**
 * The parts of a whole (ADR 0193, 0403 and 0405): how much each one is, and what moved it. The hoop
 * says it with its shape and its table with figures; what is pointed at in one is told apart in the
 * other. What does not add up is not split: each part says how far it is from the whole. States are
 * drawn by the viewer.
 */
export default function Donut(view: WidgetViewProps<ReactNode>) {
  const box = useRef<HTMLDivElement>(null);
  const room = useRoom(box);
  return <Parts view={view} box={box} room={room} />;
}

/** Everything but how much room there is: a test says it. */
export function Parts({
  view: { data, format, options, interactions },
  box,
  room,
}: {
  view: WidgetViewProps<ReactNode>;
  box?: RefObject<HTMLDivElement | null>;
  room: Room | null;
}) {
  const t = useTranslations("widgets.parts");
  const own = useTranslations("widgets.donut");
  const figures = useTranslations("widgets.figures");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const [order, setOrder] = useState<Order | null>(null);
  const words = { t, figures, shared };
  const held = useParts({ data, main: data?.main, format, interactions, chosen, words });
  const { reading, say, theme, shadesOf, now, open, setOpen } = held;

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

  if (!isHeld(held) || !reading || !say) return null;
  if (isEmpty(reading)) return <PartsMessage>{t("nothing")}</PartsMessage>;

  const drawn = chosen.says === "change" ? (reading.compares ? "change" : "half") : chosen.says;
  const pieces = new Map(layout?.hoop.pieces.map((piece) => [piece.part.key, piece]));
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
  const seen = seeParts(held, {
    shown: layout?.shown ?? [],
    hidden: layout?.hidden ?? [],
    facts: [...(total ? [total] : []), ...factsOf(reading, say, chosen, drawn)],
  });
  const { facts, lit, partOf, shownAs, pick, onFact, factShades } = seen;

  return (
    <PartsFrame
      held={held}
      seen={seen}
      box={box}
      room={room}
      chosen={chosen}
      titled={layout?.factsAt === "title"}
      isDrawn={layout !== null}
    >
      {layout ? drawing(layout) : null}
    </PartsFrame>
  );

  function drawing(found: NonNullable<typeof layout>): ReactNode {
    if (!reading || !say) return null;
    const { mode, hoop, columns, shown, hidden, first, row, headed, inner, scrolls } = found;
    const { factsAt, factsFit } = found;
    const stacked = { shadesOf: factShades, onFact, marked: held.marked };
    const narrow = room ? factsIn(facts, hoop.width, room.letters) : [];
    const half = hoop.form === "half";
    const placeOf = (part: Part) => pieces.get(part.key)?.at ?? 1;
    /** A part as it is heard without the table: what it is called and each of its figures. */
    const spoken = (part: Part) =>
      [say.name(part), ...HEARD.map((says) => say.cell(says, part).text)]
        .filter((text) => text !== "")
        .join(", ");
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
              nameOf={mode === "alone" ? spoken : null}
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

/** What is heard of a part without the table: what that one says is chosen with it. */
const HEARD = ["value", "share", "change", "percent"] as const;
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

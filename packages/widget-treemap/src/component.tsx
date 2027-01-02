import type { WidgetViewProps } from "@mixto/widgets";
import { type Fact, factsOf, wholeFact } from "@mixto/widgets-kit/parts/facts";
import { type Room, useRoom } from "@mixto/widgets-kit/parts/room";
import {
  type HeldParts,
  isEmpty,
  isHeld,
  PartsFrame,
  PartsMessage,
  seeParts,
  useParts,
} from "@mixto/widgets-kit/parts/view";
import { PLOT_NOTE } from "@mixto/widgets-kit/plot-columns";
import { useTranslations } from "next-intl";
import { type ReactNode, type RefObject, useMemo, useRef, useState } from "react";
import { ALL_OF_IT, type Item, layoutMap, type Opened, type Region, type Tile } from "./layout";
import { MapView } from "./map-view";
import { readOptions, type TreemapOptions } from "./options";
import { belowZero, shapeOf } from "./shape";

/**
 * The treemap (ADR 0193, 0403 and 0442): how much each part of something is, and what moved it. With
 * two fields, each part with what is inside it. States are drawn by the viewer.
 */
export default function Treemap(view: WidgetViewProps<ReactNode>) {
  const box = useRef<HTMLDivElement>(null);
  const room = useRoom(box);
  return <Treemapped view={view} box={box} room={room} />;
}

/** Everything but how much room there is: a test says it. */
export function Treemapped({
  view: { data, format, options, interactions },
  box,
  room,
}: {
  view: WidgetViewProps<ReactNode>;
  box?: RefObject<HTMLDivElement | null>;
  room: Room | null;
}) {
  const t = useTranslations("widgets.parts");
  const figures = useTranslations("widgets.figures");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const shaped = useMemo(() => (data ? shapeOf(data) : null), [data]);
  const held = useParts({
    data: shaped,
    main: data?.main,
    format,
    interactions,
    chosen,
    words: { t, figures, shared },
  });
  if (!isHeld(held)) return null;
  if (isEmpty(held.reading)) return <PartsMessage>{t("nothing")}</PartsMessage>;
  return <Drawn held={held} box={box} room={room} chosen={chosen} />;
}

function Drawn({
  held,
  box,
  room,
  chosen,
}: {
  held: HeldParts;
  box: RefObject<HTMLDivElement | null> | undefined;
  room: Room | null;
  chosen: TreemapOptions;
}) {
  const own = useTranslations("widgets.treemap");
  const shared = useTranslations("widgets.shared");
  const { reading, say, theme, shadesOf, main, kept, isOnPage, local, hold, emit } = held;
  const [opened, setOpened] = useState<Opened>(ALL_OF_IT);
  const wide = room ? room.width - 2 * room.inset : 0;
  const tall = room?.height ?? 0;
  const letters = room?.letters;
  const layout = useMemo(
    () =>
      letters && wide > 0
        ? layoutMap({ reading, chosen, say, letters, width: wide, height: tall, opened })
        : null,
    [reading, chosen, say, letters, wide, tall, opened],
  );

  const drawn = chosen.says === "change" ? (reading.compares ? "change" : "half") : chosen.says;
  const total = chosen.showTotal ? wholeFact(reading, say, chosen) : null;
  const { rest, gone } = reading;
  const titled = [...(layout?.regions ?? []), ...(layout?.head ? [layout.head] : [])];
  const seen = seeParts(held, {
    shown: [
      ...titled.map(({ part }) => part),
      ...(layout?.tiles ?? []).map(({ item }) => item.one),
      ...[rest, gone].filter((part) => part !== null),
    ],
    hidden: [],
    facts: [...(total ? [total] : []), ...factsOf(reading, say, chosen, drawn)],
  });
  const { pointed } = seen;
  /** With others inside it, a part is not a row: what is said of it marks it, and nothing else. */
  const facts = reading.within
    ? { ...seen, onFact: ({ key }: Fact) => held.setMarked((one) => (one === key ? null : key)) }
    : seen;
  const told = pointed?.kind === "inner" ? new Set([pointed.inner.key]) : seen.lit;
  const isChosen = ({ key, one: { row } }: Item) =>
    row !== null && (kept ? isOnPage(row) : key === local);
  const halves = drawn === "half" && reading.adds && reading.parts.length > 1;
  const isFull = chosen.says === "none" && chosen.strength === "full";
  /** What is inside a part has its color. */
  const colorOf = ({ of, one }: Item) => shadesOf(of ?? one);
  const coverOf = ({ item, strong }: Tile): string => {
    const shades = colorOf(item);
    if (isFull) return shades.full;
    if (isChosen(item)) return shades.strong;
    return halves ? (strong ? shades.strong : shades.pale) : shades.soft;
  };
  const spoken = ({ of, one, name }: Item): string =>
    [
      of ? say.t("inPart", { name, part: say.name(of) }) : name,
      ...chosen.figures.map(({ says }) => say.cell(says, one).text),
    ]
      .filter((text) => text !== "")
      .join(", ");
  // What was pointed at is somewhere else, or not there.
  const closer = ({ part }: Region) => {
    held.setSpot(null);
    setOpened((before) =>
      part.kind === "rest"
        ? { ...before, deeper: before.deeper + 1 }
        : { part: part.key, deeper: 0 },
    );
  };
  const back = () => {
    held.setSpot(null);
    setOpened(({ part, deeper }) => (deeper > 0 ? { part, deeper: deeper - 1 } : ALL_OF_IT));
  };
  const below = belowZero(main);

  return (
    <>
      <PartsFrame
        held={held}
        seen={facts}
        box={box}
        room={room}
        chosen={chosen}
        titled
        isDrawn={layout !== null}
      >
        {layout ? (
          <div className="absolute inset-0 px-card">
            <MapView
              layout={layout}
              across={wide}
              down={tall}
              theme={theme}
              label={own(reading.adds ? "label" : "labelApart")}
              coverOf={coverOf}
              shadesOf={colorOf}
              told={told}
              isChosen={isChosen}
              spoken={spoken}
              onPick={({ key, one: { row } }) => {
                if (row === null) return;
                emit(row);
                hold(key);
              }}
              opens={({ part }) => say.t("inside", { name: say.name(part) })}
              onOpen={closer}
              back={{ label: own("back"), onBack: back }}
            />
          </div>
        ) : null}
      </PartsFrame>
      {below.count > 0 ? (
        <p className={PLOT_NOTE}>
          {reading.adds
            ? shared("partsBelow", { count: below.count, value: say.value(below.amount) })
            : own("skipped", { count: below.count })}
        </p>
      ) : null}
    </>
  );
}

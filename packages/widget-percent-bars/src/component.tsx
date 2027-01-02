import type { WidgetViewProps } from "@mixto/widgets";
import { type Room, useRoom } from "@mixto/widgets-kit/parts/room";
import { isEmpty, isHeld, PartsMessage, useParts } from "@mixto/widgets-kit/parts/view";
import { PLOT_NOTE } from "@mixto/widgets-kit/plot-columns";
import { useTranslations } from "next-intl";
import { type ReactNode, type RefObject, useCallback, useMemo, useRef } from "react";
import { One } from "./one";
import { readOptions } from "./options";
import { Several } from "./several";
import { belowZero, shapeOf } from "./shape";

/**
 * The 100 % bars (ADR 0193, 0403 and 0441). Without a category, a single bar split in its parts: how
 * much each one is and what moved it. With one, a bar for each, all of them compared by the part that
 * starts at the same edge. States are drawn by the viewer.
 */
export default function PercentBars(view: WidgetViewProps<ReactNode>) {
  const box = useRef<HTMLDivElement>(null);
  const room = useRoom(box);
  return <Bars view={view} box={box} room={room} />;
}

/** Everything but how much room there is: a test says it. */
export function Bars({
  view: { data, format, options, interactions },
  box,
  room,
}: {
  view: WidgetViewProps<ReactNode>;
  box?: RefObject<HTMLDivElement | null>;
  room: Room | null;
}) {
  const t = useTranslations("widgets.parts");
  const own = useTranslations("widgets.percentBars");
  const figures = useTranslations("widgets.figures");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const numbered = useCallback((number: number) => shared("seriesNumber", { number }), [shared]);
  const shaped = useMemo(() => (data ? shapeOf(data, numbered) : null), [data, numbered]);
  const held = useParts({
    data: shaped?.parts,
    main: data?.main,
    format,
    interactions,
    chosen,
    words: { t, figures, shared },
    // Of several, what is chosen is a row of its cells.
    sourceOf: shaped?.partSource ?? shaped?.sourceOf,
  });
  if (!shaped || !isHeld(held)) return null;
  const { reading, write } = held;
  // Before looking at its parts: of what does not add up, nobody may know what each one is.
  if (shaped.kind === "several" && shaped.apart) return <PartsMessage>{own("apart")}</PartsMessage>;
  if (!write.comparable(...shaped.measures)) return <PartsMessage>{own("otherUnit")}</PartsMessage>;
  if (isEmpty(reading)) return <PartsMessage>{own("nothing")}</PartsMessage>;
  const place = { held, box, room, chosen };
  if (shaped.kind === "one") {
    return <One {...place} said={{ label: own("one"), apart: own("apart") }} />;
  }
  const negatives = belowZero(held.main);
  return (
    <>
      <Several {...place} shaped={shaped} label={own("label")} />
      {negatives > 0 ? <p className={PLOT_NOTE}>{own("negatives", { count: negatives })}</p> : null}
    </>
  );
}

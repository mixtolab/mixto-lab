/** A single bar split in its parts, with what does not fit in it in a list under it. */
import { countUp } from "@mixto/widgets-kit/entrance";
import { Figure } from "@mixto/widgets-kit/figure";
import { planned } from "@mixto/widgets-kit/parts/columns";
import { factsOf, wholeFact } from "@mixto/widgets-kit/parts/facts";
import type { Order, Part } from "@mixto/widgets-kit/parts/reading";
import { letterClass, type Room } from "@mixto/widgets-kit/parts/room";
import { PartsTable } from "@mixto/widgets-kit/parts/table";
import { type HeldParts, PartsFrame, seeParts } from "@mixto/widgets-kit/parts/view";
import { FIGURE_TONES, PLOT_NOTE } from "@mixto/widgets-kit/plot-columns";
import { type RefObject, useMemo, useState } from "react";
import { layoutOne } from "./layout-one";
import type { PercentBarsOptions } from "./options";
import { StripMark, StripView } from "./strip-view";

/** How many lists there are, side by side. */
const LISTS = ["", "", "grid-cols-2 pl-2", "grid-cols-3 pl-2"] as const;

export interface Said {
  /** What the drawing is, for whoever does not see it. */
  readonly label: string;
  /** Why there is no bar. */
  readonly apart: string;
}

export function One({
  held,
  box,
  room,
  chosen,
  said,
}: {
  held: HeldParts;
  box: RefObject<HTMLDivElement | null> | undefined;
  room: Room | null;
  chosen: PercentBarsOptions;
  said: Said;
}) {
  const [order, setOrder] = useState<Order | null>(null);
  const { reading, say, theme, shadesOf, now, open, setOpen } = held;
  const sorted = order ?? chosen.order;
  const layout = useMemo(() => {
    if (!room) return null;
    const lines = [...reading.parts, ...reading.below, reading.rest, reading.gone].filter(
      (part) => part !== null,
    );
    return layoutOne({
      reading,
      chosen,
      say,
      room,
      unit: theme.space,
      choices: planned(chosen.columns, lines, say, room.letters, theme.space),
      order: sorted,
      open,
    });
  }, [reading, chosen, say, room, theme, sorted, open]);

  const drawn = chosen.says === "change" ? (reading.compares ? "change" : "half") : chosen.says;
  const over = layout?.over ?? false;
  const total = chosen.showTotal && !over ? wholeFact(reading, say, chosen) : null;
  const seen = seeParts(held, {
    shown: layout?.shown ?? [],
    hidden: layout?.hidden ?? [],
    facts: [...(total ? [total] : []), ...factsOf(reading, say, chosen, drawn)],
  });
  const { lit, pick } = seen;
  const wide = room ? room.width - 2 * room.inset : 0;
  const pieces = new Map(layout?.strip.map((one) => [one.part.key, one]));
  const placeOf = (part: Part) => {
    const piece = pieces.get(part.key);
    return piece && wide > 0 ? (piece.from + piece.to) / 2 / wide : 1;
  };
  const listed = new Set(layout?.lists.flat().map(({ key }) => key));
  /** A part as it is heard: what it is called and each of its figures. */
  const spoken = (part: Part) =>
    [say.name(part), ...(layout?.columns ?? []).map(({ key }) => say.cell(key, part).text)]
      .filter((text) => text !== "")
      .join(", ");
  const changed = say.changed(reading.whole, chosen.totalChange, true);
  const halves = drawn === "half" && reading.adds && reading.parts.length > 1;
  const rest =
    (layout?.hidden.length ?? 0) > 0 || open
      ? { open, onToggle: () => setOpen((before) => !before) }
      : null;

  return (
    <PartsFrame
      held={held}
      seen={seen}
      box={box}
      room={room}
      chosen={chosen}
      titled
      isDrawn={layout !== null}
    >
      {layout ? (
        <div className="absolute inset-0 flex min-h-0 min-w-0 flex-col gap-1.5">
          {over ? (
            <p data-whole="" className="m-0 flex min-w-0 items-baseline gap-2 px-card">
              <span className="sr-only">{say.total}</span>
              <Figure
                text={say.whole(reading.whole.now)}
                size={letterClass("display")}
                count={countUp(reading.whole.now.raw, (raw) => say.whole({ raw, value: null }))}
                wholeUnit
              />
              {changed === null ? null : (
                <span className="numeric min-w-0 truncate text-caption">
                  <span className={FIGURE_TONES[say.change(reading.whole, true).tone]}>
                    {changed}
                  </span>{" "}
                  <span className="text-muted-foreground">{say.head("change")}</span>
                </span>
              )}
            </p>
          ) : null}
          {layout.bar ? (
            <div className="px-card">
              <StripView
                strip={layout.strip}
                inside={layout.inside}
                size={layout.bar}
                across={wide}
                unit={theme.space}
                theme={theme}
                shadesOf={shadesOf}
                label={said.label}
                halves={halves}
                full={chosen.says === "none" && chosen.strength === "full"}
                told={lit}
                chosen={now?.key ?? null}
                nameOf={(part) =>
                  listed.has(part.key) || part.kind === "gone" ? null : spoken(part)
                }
                onPick={pick}
              />
            </div>
          ) : (
            <p className={`${PLOT_NOTE} px-card`}>{said.apart}</p>
          )}
          {layout.lists.every((list) => list.length === 0) && reading.below.length === 0 ? null : (
            <div className={`grid min-h-0 min-w-0 gap-x-1 ${LISTS[layout.lists.length] ?? ""}`}>
              {layout.lists.map((lines, at) => (
                <PartsTable
                  // Each list is the place it has.
                  // biome-ignore lint/suspicious/noArrayIndexKey: see above
                  key={at}
                  label={said.label}
                  lines={lines}
                  below={at === 0 ? reading.below : []}
                  columns={layout.columns}
                  row={layout.row}
                  headed={layout.headed}
                  say={say}
                  placeOf={placeOf}
                  mark={(part) => (
                    <StripMark
                      piece={pieces.get(part.key)}
                      across={wide}
                      shades={shadesOf(part)}
                      mark={layout.bar ? chosen.mark : "none"}
                    />
                  )}
                  sorting={{ order: sorted, onSort: setOrder }}
                  told={lit}
                  chosen={now?.key ?? null}
                  onPick={pick}
                  rest={open && at < layout.lists.length - 1 ? null : rest}
                  inner={null}
                  wide={layout.lists.length === 1}
                  air={layout.air}
                  scrolls={layout.scrolls}
                />
              ))}
            </div>
          )}
        </div>
      ) : null}
    </PartsFrame>
  );
}

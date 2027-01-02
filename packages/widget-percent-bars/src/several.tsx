/** Several bars, each one a whole: all of them compared by the part that starts at the same edge. */
import { paintOf, type Shades } from "@mixto/widgets-kit/parts/paint";
import type { Room } from "@mixto/widgets-kit/parts/room";
import { type HeldParts, PartsFrame, type Seen } from "@mixto/widgets-kit/parts/view";
import { useTranslations } from "next-intl";
import { type RefObject, useMemo, useState } from "react";
import { bandsOf } from "./bands";
import { CellCard } from "./cell-card";
import { type Bar, type Cell, type Crossing, cellOf } from "./crossing";
import type { Drawn } from "./drawn";
import { areDates, layoutSeveral } from "./layout-several";
import { Lying } from "./lying-view";
import type { BarsOrder, PercentBarsOptions } from "./options";
import { PartNames } from "./part-names";
import { barFacts, barsSayer } from "./say-several";
import type { Shaped } from "./shape";
import { Standing } from "./standing-view";

/** Without any part there is nothing to paint. */
const NO_SHADES: Shades = { full: "", soft: "", strong: "", pale: "", faint: "" };

export function Several({
  held,
  shaped,
  box,
  room,
  chosen,
  label,
}: {
  held: HeldParts;
  shaped: Shaped;
  box: RefObject<HTMLDivElement | null> | undefined;
  room: Room | null;
  chosen: PercentBarsOptions;
  label: string;
}) {
  const own = useTranslations("widgets.percentBars");
  const [first, setFirst] = useState<string | null>(null);
  const [order, setOrder] = useState<BarsOrder | null>(null);
  const { reading, say, theme, write, shared, open, setOpen, spot, told, marked } = held;
  const { emit, hold, local, kept, isOnPage, setMarked } = held;
  const { cells } = shaped;
  const column = cells?.columns.find(({ name }) => name === cells.slots.within?.[0]);
  const sorted = order ?? chosen.barsOrder;

  const layout = useMemo(() => {
    if (!room) return null;
    const goodWhen = reading.pending && !chosen.judgeOpenPeriod ? "neither" : chosen.goodWhen;
    const nameOf = write.of(column);
    return layoutSeveral({
      shaped,
      reading,
      chosen,
      say,
      room,
      unit: theme.space,
      first,
      order: sorted,
      open,
      nameOf: ({ name }) => nameOf(name),
      saysOf: (crossing, subject, named) =>
        barsSayer({
          crossing,
          subject,
          named,
          column,
          say,
          write,
          chosen,
          goodWhen,
          words: {
            points: (value) => shared("points", { value }),
            versus: chosen.totalLabel.trim()
              ? shared("versus", { value: say.total })
              : own("versusTotal"),
          },
        }),
    });
  }, [shaped, reading, chosen, say, room, theme, first, sorted, open, column, write, shared, own]);

  // The color of each part is that of its place among all of them, whichever goes first.
  const paint = useMemo(() => paintOf(theme, chosen), [theme, chosen]);
  const partOf = (key: string) => layout?.arranged.shown.find((part) => part.key === key);
  const shadesOf = (key: string) => {
    const part = partOf(key) ?? reading.parts[0];
    return part ? paint(part) : NO_SHADES;
  };

  const crossing: Crossing = layout?.crossing ?? { bars: [], hidden: [], whole: null };
  const subject = layout?.subject ?? "";
  const withTotal = chosen.showTotal && !layout?.withWhole;
  // Each part in the whole of its color leaves none to tell apart what is over or under.
  const isPlain = chosen.paint === "many" && chosen.others === "full";
  const against = isPlain ? "none" : chosen.against;
  const facts = layout
    ? barFacts(crossing, subject, say, layout.says, { ...chosen, against }, withTotal)
    : [];
  const every = [...(crossing.whole ? [crossing.whole] : []), ...crossing.bars];
  const pointed = every
    .flatMap((bar) => bar.cells.map((cell) => ({ bar, cell })))
    .find(({ cell }) => spot?.kind === "inner" && cell.key === spot.key);
  const lit = new Set([...told, ...(facts.find(({ key }) => key === marked)?.parts ?? [])]);
  const gatheredBar = (key: string) =>
    crossing.hidden.some((bar) => bar.key === key) ? "rest" : key;
  const litBars = new Set([...lit].map(gatheredBar));
  /** What the page keeps or, when it keeps nothing, what was touched here. */
  const isChosen = ({ key, row }: Cell) => (kept ? row !== null && isOnPage(row) : key === local);
  const toldCells = new Set([
    ...(pointed ? [pointed.cell.key] : []),
    ...every.flatMap((bar) => bar.cells.filter(isChosen).map(({ key }) => key)),
  ]);

  const pickCell = (bar: Bar, cell: Cell | undefined) => {
    if (bar.kind === "rest") {
      if (crossing.hidden.length > 0) setOpen(true);
      return;
    }
    if (bar.kind === "whole") {
      // Of everything there is no row to choose: it is the part that is brought to the edge.
      if (cell) setFirst(cell.of);
      return;
    }
    if (!cell || cell.row === null) return;
    emit(cell.row);
    hold(cell.key);
  };

  const seen: Seen = {
    facts,
    lit: litBars,
    pointed: pointed
      ? {
          kind: "inner",
          inner: {
            key: pointed.cell.key,
            of: pointed.cell.of,
            name: pointed.bar.name,
            now: pointed.cell.now,
            before: pointed.cell.before,
            row: pointed.cell.row ?? -1,
          },
          part: partOf(pointed.cell.of),
        }
      : null,
    partOf: (key) => (key === undefined ? undefined : partOf(key)),
    shownAs: gatheredBar,
    pick: () => {},
    onFact: (fact) => setMarked((before) => (before === fact.key ? null : fact.key)),
    factShades: () => shadesOf(subject),
  };
  const spoken = (bar: Bar): string =>
    write.list(
      bar.cells.flatMap((cell) =>
        cell.share ? [`${partName(cell.of)} ${layout?.says.share(cell) ?? ""}`] : [],
      ),
    );
  const drawn: Drawn | null = layout && {
    layout,
    chosen,
    say,
    label,
    look: {
      theme,
      shadesOf,
      single: chosen.paint === "one",
      strong: isPlain || (against === "none" && chosen.strength === "full"),
      others: isPlain,
      told: toldCells,
    },
    bandsIn: (bar, long) => bandsOf(bar, subject, long, against, layout.says.whole),
    names:
      layout.names === null ? null : (
        <PartNames
          parts={layout.arranged.shown.map((part) => ({ key: part.key, name: say.name(part) }))}
          first={subject}
          colored={chosen.paint === "many"}
          shadesOf={shadesOf}
          title={own("parts")}
          onPick={setFirst}
        />
      ),
    lit: litBars,
    isChosen,
    touches: (bar, cell) =>
      bar.kind === "rest" ? crossing.hidden.length > 0 : bar.kind === "bar" && cell?.row != null,
    pick: pickCell,
    spoken,
  };

  return (
    <PartsFrame
      held={held}
      seen={seen}
      box={box}
      room={room}
      chosen={chosen}
      titled
      isDrawn={layout !== null}
      card={() =>
        pointed && layout ? (
          <CellCard
            bar={pointed.bar}
            cell={pointed.cell}
            part={partName(pointed.cell.of)}
            whole={crossing.whole ? cellOf(crossing.whole, pointed.cell.of) : undefined}
            say={say}
            says={layout.says}
            chosen={chosen}
            words={{
              ofBar: say.t("ofPart", { name: layout.says.name(pointed.bar) }),
              ofAll: chosen.totalLabel.trim()
                ? say.t("ofPart", { name: say.total })
                : held.figures("share"),
            }}
          />
        ) : null
      }
    >
      {drawn && room ? (
        drawn.layout.upright ? (
          <Standing drawn={drawn} room={room} dated={areDates(shaped)} isSaid={withTotal} />
        ) : (
          <Lying
            drawn={drawn}
            room={room}
            order={sorted}
            onSort={setOrder}
            open={open && crossing.hidden.length === 0}
            onFewer={() => setOpen(false)}
            heads={{ bar: say.within || own("bar"), split: own("split") }}
          />
        )
      ) : null}
    </PartsFrame>
  );

  function partName(key: string): string {
    const part = partOf(key);
    return part ? say.name(part) : "";
  }
}

/** Several bars lying down: a table where each line is a name, its bar and its figures. */
import { PICK_TARGET } from "@mixto/widgets-kit/control";
import { coordinate } from "@mixto/widgets-kit/outline";
import type { Words } from "@mixto/widgets-kit/parts/ink";
import type { Room } from "@mixto/widgets-kit/parts/room";
import { CHEVRON, ENDS, Figures, HEAD_TEXT, Heads, HOVER } from "@mixto/widgets-kit/parts/table";
import { useId } from "react";
import { clearOf } from "./bands";
import { BandsView, lying } from "./bands-view";
import { type Bar, cellOf } from "./crossing";
import type { Drawn } from "./drawn";
import { PAD } from "./inside";
import type { BarsOrder, FigureKey, Thickness } from "./options";

/** In pixels: over and under a bar in its line. */
const AROUND: Readonly<Record<Thickness, number>> = { thin: 6, medium: 3, thick: 1 };
/** In each piece of the line of everything: its dashes go on from one bar to the next. */
const DASHES = { pieces: 6, each: "0.5 0.5" } as const;

const SORTS = {
  value: ["largest", "smallest"],
  whole: ["share", "least"],
  points: ["up", "down"],
} as const satisfies Partial<Record<FigureKey, readonly [BarsOrder, BarsOrder]>>;

export function Lying({
  drawn,
  room: { letters },
  order,
  onSort,
  open,
  onFewer,
  heads,
}: {
  drawn: Drawn;
  room: Room;
  order: BarsOrder;
  onSort: (order: BarsOrder) => void;
  /** What was gathered is there: how to gather it again. */
  open: boolean;
  onFewer: () => void;
  /** What the columns of the names and of the bars are called. */
  heads: { readonly bar: string; readonly split: string };
}) {
  const id = useId();
  const { layout, chosen, say, label, look, bandsIn, names, lit } = drawn;
  const { isChosen, touches, pick, spoken } = drawn;
  const { columns, row, long, says, nameBox, scrolls, subject, crossing, share } = layout;
  const unit = look.theme.space;
  const tall = row.units * unit;
  const air = AROUND[chosen.thickness];
  const place = lying(air, tall - air);
  const line = chosen.showLine && says.whole !== null ? says.whole * long : null;
  const rows = [...(layout.withWhole && crossing.whole ? [crossing.whole] : []), ...crossing.bars];
  const middle = tall / 2;
  const first = (bar: Bar): readonly Words[] => {
    const text = says.share(cellOf(bar, subject));
    if (share !== "inside" || text === "") return [];
    return [{ text, x: PAD, y: middle, letter: "figure", tone: "plain" }];
  };
  const isWide = layout.names === "wide";
  const headed = isWide || layout.names === "head" || columns.length > 0;
  const before = share === "beside" ? 2 : 1;
  const named = `block truncate ${nameBox ?? ""}`;
  return (
    <div className="absolute inset-0 flex min-h-0 min-w-0 flex-col gap-1.5">
      {layout.names === "above" ? <div className="px-card">{names}</div> : null}
      <div className={`min-h-0 min-w-0 ${scrolls ? "overflow-y-auto overscroll-contain" : ""}`}>
        <table aria-label={label} className="w-full border-separate border-spacing-0 text-body">
          <thead
            className={headed ? (scrolls ? "sticky top-0 z-1 bg-card" : undefined) : "sr-only"}
          >
            <Heads
              columns={columns}
              sortBy={(name) => say.t("sortBy", { name })}
              // From the edge of the cell, the names go over those of the bars too.
              spans={isWide ? before + 1 : undefined}
              before={
                isWide ? undefined : (
                  <>
                    <th scope="col" className={`${HEAD_TEXT} text-left`}>
                      <span className="sr-only">{heads.bar}</span>
                    </th>
                    {share === "beside" ? (
                      <th scope="col" className={HEAD_TEXT}>
                        <span className="sr-only">{say.head("share")}</span>
                      </th>
                    ) : null}
                  </>
                )
              }
              title={
                isWide ? (
                  names
                ) : layout.names === "head" ? (
                  <div className="pl-3">{names}</div>
                ) : (
                  <span className="sr-only">{heads.split}</span>
                )
              }
              wraps
              lined={false}
              sorting={{ order, onSort }}
              sorts={SORTS}
              wide
            />
          </thead>
          <tbody>
            {rows.map((bar, at) => {
              const cell = cellOf(bar, subject);
              const opens = bar.kind === "rest" && crossing.hidden.length > 0;
              const isWhole = bar.kind === "whole";
              const bands = bandsIn(bar, long);
              const name = says.name(bar);
              return (
                <tr
                  key={bar.key}
                  data-bar={bar.key}
                  data-wide=""
                  data-enter="row"
                  data-told={lit.has(bar.key) ? "" : undefined}
                  data-chosen={bar.cells.some(isChosen) ? "" : undefined}
                  className={`${row.row} ${HOVER} ${ENDS}`}
                >
                  <th
                    scope="row"
                    className={`p-0 text-left whitespace-nowrap ${isWhole ? "font-strong" : "font-regular"}`}
                  >
                    {!isWhole && (opens || touches(bar, cell)) ? (
                      <button
                        type="button"
                        aria-pressed={opens ? undefined : cell !== undefined && isChosen(cell)}
                        aria-expanded={opens ? false : undefined}
                        onClick={() => pick(bar, cell)}
                        className={`${PICK_TARGET} no-underline! ${nameBox && !opens ? named : ""}`}
                      >
                        {name}
                        {opens ? CHEVRON : null}
                      </button>
                    ) : (
                      <span className={nameBox ? named : undefined}>{name}</span>
                    )}
                  </th>
                  {share === "beside" ? (
                    <td className="numeric p-0 pl-3 text-right font-emphasis whitespace-nowrap">
                      {says.share(cell)}
                    </td>
                  ) : null}
                  <td className="w-full p-0 pl-3">
                    {bands.bands.length === 0 ? null : (
                      <svg
                        role="img"
                        aria-label={spoken(bar)}
                        data-enter="line"
                        viewBox={`0 0 ${coordinate(long)} ${coordinate(tall)}`}
                        preserveAspectRatio="xMinYMid meet"
                        // Over the button of its name, which takes the whole line: each stretch is touched.
                        className={`relative z-1 block w-full touch-manipulation overflow-visible ${row.row}`}
                      >
                        <BandsView
                          id={`${id}-${at}`}
                          bands={bands}
                          place={place}
                          look={{ ...look, onPick: (one) => pick(bar, one) }}
                          words={first(bar)}
                          written={({ cell, from, to }) => {
                            const text = chosen.shares === "all" ? says.share(cell) : "";
                            const wide = letters.caption.widthOf(text);
                            const x = clearOf([from, to], wide, isWhole ? null : line);
                            if (text === "" || x === null) return null;
                            return {
                              words: [{ text, x: 0, y: middle, letter: "small", tone: "plain" }],
                              x,
                            };
                          }}
                        />
                        {line === null || isWhole ? null : (
                          <path
                            data-line=""
                            d={`M${coordinate(line)} 0V${coordinate(tall)}`}
                            pathLength={DASHES.pieces}
                            strokeDasharray={DASHES.each}
                            fill="none"
                            className="pointer-events-none stroke-foreground stroke-(length:--mx-border-thin)"
                          />
                        )}
                      </svg>
                    )}
                  </td>
                  <Figures columns={columns} one={{ bar, cell }} say={says} lined={false} />
                </tr>
              );
            })}
            {open ? (
              <tr data-wide="" className={`${row.row} ${HOVER} ${ENDS}`}>
                <td colSpan={columns.length + before + 1} className="p-0 text-muted-foreground">
                  <button type="button" aria-expanded onClick={onFewer} className={PICK_TARGET}>
                    {say.t("fewer")}
                  </button>
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

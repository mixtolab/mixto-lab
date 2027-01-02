/**
 * The map itself (ADR 0396): a table with its figures, and behind it its colors, drawn over the
 * same columns. What somebody points at is drawn on top, so that the cells are not drawn again.
 */
import { type ChartTheme, mixThemeColors } from "@mixto/core";
import { EntranceContext } from "@mixto/widgets-kit/entrance";
import { type PlotHead, saidOnce } from "@mixto/widgets-kit/plot-columns";
import {
  type MouseEvent,
  memo,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { inkOver, type Scale } from "./color";
import { APART, BARS, GAP, type Layout, type Spot, spotAt } from "./layout";
import type { HeatmapOptions } from "./options";
import type { Cell, Reading } from "./read";
import type { Sayer } from "./say";

const CARD =
  "pointer-events-none absolute z-10 w-max min-w-44 max-w-72 rounded-theme border-(length:--mx-border-thin) border-border-strong bg-card px-3 py-2.5 text-left text-caption text-card-foreground shadow-floating";
const TABLE = "w-full table-fixed border-collapse";
const NAME = "truncate p-0 pl-card pr-2 text-left text-caption font-regular text-muted-foreground";
const FIGURE = "numeric overflow-hidden whitespace-nowrap p-0 text-caption font-emphasis";
const IN_CELL = `${FIGURE} text-center`;
/** Half of what separates two cells. */
const SEAM = 1;
const ROUND = 3;
/** A bar that is not nothing is always seen. */
const LEAST = 2;

const INKS = { text: "text-card-foreground", background: "text-card" } as const;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly across: number;
  readonly down: number;
}

/** A box with its corners rounded: all of them, or only those of the end of a bar. */
function boxPath(
  { x, y, across, down }: Box,
  corners: "all" | "top" | "right" = "all",
  round = ROUND,
): string {
  const r = Math.min(round, across / 2, down / 2);
  const [topLeft, topRight, bottomRight, bottomLeft] = {
    all: [r, r, r, r],
    top: [r, r, 0, 0],
    right: [0, r, r, 0],
  }[corners] as [number, number, number, number];
  const [right, bottom] = [x + across, y + down];
  return `M${x + topLeft} ${y}H${right - topRight}Q${right} ${y} ${right} ${y + topRight}V${bottom - bottomRight}Q${right} ${bottom} ${right - bottomRight} ${bottom}H${x + bottomLeft}Q${x} ${bottom} ${x} ${bottom - bottomLeft}V${y + topLeft}Q${x} ${y} ${x + topLeft} ${y}Z`;
}

const inset = ({ x, y, across, down }: Box): Box => ({
  x: x + SEAM,
  y: y + SEAM,
  across: Math.max(1, across - SEAM * 2),
  down: Math.max(1, down - SEAM * 2),
});

const cellBox = (at: Layout, x: number, y: number): Box =>
  inset({ x: at.start + x * at.each, y: at.top + y * at.row, across: at.each, down: at.row });

/** Where what a whole row comes to goes, beside its cells. */
const endBox = (at: Layout, y: number, padding: number): Box =>
  inset({
    x: at.width - at.end + GAP,
    y,
    across: at.end - GAP - padding,
    down: at.row,
  });

const footBox = (at: Layout, x: number): Box =>
  inset({ x: at.start + x * at.each, y: at.foot, across: at.each, down: at.row });

/** The bar of a column, over its name, and that of a row, beside its cells. */
function barOfColumn(at: Layout, x: number, share: number): Box {
  const most = at.bars - at.label - SEAM * 2;
  const down = Math.max(LEAST, most * share);
  return {
    x: at.start + x * at.each + SEAM,
    y: at.bars - SEAM - down,
    across: Math.max(1, at.each - SEAM * 2),
    down,
  };
}
const barOfRow = (at: Layout, y: number, share: number): Box => ({
  x: at.width - at.end + GAP,
  y: at.top + y * at.row + SEAM,
  across: Math.max(LEAST, at.barRoom * share),
  down: at.row - SEAM * 2,
});

const largest = (lines: Reading["rows"]) => {
  const figures = lines.map(({ figure }) => figure ?? Number.NEGATIVE_INFINITY);
  const most = Math.max(...figures);
  return { most, at: Number.isFinite(most) ? figures.indexOf(most) : -1 };
};
/** Under zero there is no bar: how long it is would say the opposite. */
const shareOf = (figure: number | null, most: number) =>
  figure === null || figure < 0 || most <= 0 ? null : figure / most;

const grown = ({ x, y, across, down }: Box, by: number): Box => ({
  x: x - by,
  y: y - by,
  across: across + by * 2,
  down: down + by * 2,
});
/** Around the cell, what parts it from its ring, and up to where the ring goes. */
const RING_AIR = 1.5;
const RING_EDGE = 3;

/** A ring that is told apart over any color: between it and the cell goes what is behind them. */
function Ring({ box, of }: { box: Box; of: "pointed" | "marked" }) {
  const inner = boxPath(grown(box, RING_AIR), "all", ROUND + RING_AIR);
  return (
    <g data-heat-ring={of}>
      <path fillRule="evenodd" d={`${inner}${boxPath(box)}`} className="fill-card" />
      <path
        fillRule="evenodd"
        d={`${boxPath(grown(box, RING_EDGE), "all", ROUND + RING_EDGE)}${inner}`}
        className="fill-card-foreground"
      />
    </g>
  );
}

/** Everything the map is drawn from. It is one object: while it is the same, nothing is drawn again. */
export interface MapParts {
  readonly reading: Reading;
  readonly layout: Layout;
  readonly scale: Scale;
  readonly say: Sayer;
  readonly chosen: HeatmapOptions;
  readonly theme: ChartTheme;
  /** The padding of the cell of the page. */
  readonly padding: number;
}

/** The colors of the bars: those of the scale or, when it says another thing, only ink. */
function barsOf({ scale, theme }: Pick<MapParts, "scale" | "theme">) {
  if (scale.ramp) {
    return { soft: scale.ramp[1] ?? theme.text, strong: scale.ramp[3] ?? theme.text };
  }
  return {
    soft: mixThemeColors(theme.background, theme.text, 0.14),
    strong: mixThemeColors(theme.background, theme.text, 0.4),
  };
}

/** A drawing over the same room as the table, which stretches with it. */
function Sheet({ layout, children }: { layout: Layout; children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      preserveAspectRatio="none"
      className="pointer-events-none absolute inset-0 block size-full overflow-visible fill-none"
    >
      {children}
    </svg>
  );
}

const Colors = memo(function Colors({ parts }: { parts: MapParts }) {
  const { reading, layout, scale, say, chosen, padding } = parts;
  const { cells, blanks, rows, columns, kind, whole } = reading;
  const bars = barsOf(parts);
  const [byRows, byColumns] = [largest(rows), largest(columns)];
  const adds = kind === "total";
  const ring = chosen.mark === "high" ? reading.high : chosen.mark === "low" ? reading.low : null;
  const best = byColumns.at < 0 ? undefined : columns[byColumns.at];
  return (
    <Sheet layout={layout}>
      {layout.bars > 0
        ? columns.map(({ figure, key }, x) => {
            const share = shareOf(figure, byColumns.most);
            return share === null ? null : (
              <path
                // The place across is the identity of a column.
                // biome-ignore lint/suspicious/noArrayIndexKey: see above
                key={`${x}:${String(key)}`}
                data-heat-bar="column"
                d={boxPath(barOfColumn(layout, x, share), "top")}
                fill={x === byColumns.at ? bars.strong : bars.soft}
              />
            );
          })
        : null}
      {layout.bars > 0 && best?.figure != null && byColumns.most > 0 ? (
        <BarLabel layout={layout} x={byColumns.at} share={1} text={say.sum(best.figure)} />
      ) : null}
      {cells.map(({ x, y, value }) => (
        <path
          key={`${x}:${y}`}
          data-heat-cell=""
          d={boxPath(cellBox(layout, x, y))}
          fill={scale.of(value, y)}
        />
      ))}
      {blanks.map(({ x, y }) => (
        <path
          key={`${x}:${y}`}
          data-heat-blank=""
          d={boxPath(cellBox(layout, x, y))}
          strokeDasharray="3 3"
          className="stroke-border-strong stroke-(length:--mx-border-thin)"
        />
      ))}
      {layout.byRow
        ? rows.map(({ figure }, y) => {
            if (figure === null) return null;
            if (!adds) {
              return (
                <path
                  // The place down is the identity of a row.
                  // biome-ignore lint/suspicious/noArrayIndexKey: see above
                  key={y}
                  data-heat-sum="row"
                  d={boxPath(endBox(layout, layout.top + y * layout.row, padding))}
                  fill={scale.of(figure)}
                />
              );
            }
            const share = layout.barRoom > 0 ? shareOf(figure, byRows.most) : null;
            return share === null ? null : (
              <path
                // biome-ignore lint/suspicious/noArrayIndexKey: as above
                key={y}
                data-heat-bar="row"
                d={boxPath(barOfRow(layout, y, share), "right")}
                fill={y === byRows.at ? bars.strong : bars.soft}
              />
            );
          })
        : null}
      {!adds && layout.footed
        ? columns.map(({ figure }, x) =>
            figure === null ? null : (
              <path
                // biome-ignore lint/suspicious/noArrayIndexKey: the place across, as above
                key={x}
                data-heat-sum="column"
                d={boxPath(footBox(layout, x))}
                fill={scale.of(figure)}
              />
            ),
          )
        : null}
      {!adds && layout.footed && layout.byRow && whole !== null ? (
        <path
          data-heat-sum="whole"
          d={boxPath(endBox(layout, layout.foot, padding))}
          fill={scale.of(whole)}
        />
      ) : null}
      {ring ? <Ring of="marked" box={cellBox(layout, ring.x, ring.y)} /> : null}
    </Sheet>
  );
});

/** What a column comes to, over its bar. Near an edge it does not go past it. */
function BarLabel({
  layout,
  x,
  share,
  text,
}: {
  layout: Layout;
  x: number;
  share: number;
  text: string;
}) {
  const { across, x: left, y } = barOfColumn(layout, x, share);
  return (
    <text
      x={left + across / 2}
      y={y - 5}
      textAnchor="middle"
      className="numeric fill-card-foreground stroke-card stroke-(length:--mx-border-thick) text-caption font-emphasis [paint-order:stroke]"
    >
      {text}
    </text>
  );
}

function Head({
  head,
  year,
  breaks,
}: {
  head: PlotHead;
  /** Its year, if this is the one that says it. */
  year: string | undefined;
  breaks: boolean;
}) {
  const { text, over, under, full } = head;
  return (
    <>
      <span aria-hidden="true" className={head.loose ? "flex flex-col items-center" : "block"}>
        {year === undefined ? null : <span className="block">{year}</span>}
        {over === undefined ? null : <span className="block">{over}</span>}
        <span className={breaks ? "block" : "block truncate"}>{text}</span>
        {under === undefined ? null : <span className="block">{under}</span>}
      </span>
      <span className="sr-only">{full}</span>
    </>
  );
}

/** The name of a row or of what it comes to. One that was hidden is still heard. */
function Name({ text, isSeen }: { text: string; isSeen: boolean }) {
  return isSeen ? text : <span className="sr-only">{text}</span>;
}

/** A figure as it fits and, for a screen reader, whole. */
function Said({ text, full }: { text: string | null; full: string }) {
  if (text === full) return text;
  return (
    <>
      {text === null ? null : <span aria-hidden="true">{text}</span>}
      <span className="sr-only">{full}</span>
    </>
  );
}

function Widths({ layout, count }: { layout: Layout; count: number }) {
  return (
    <colgroup>
      <col className={layout.names} />
      <col span={count} />
      <col className={layout.after} />
    </colgroup>
  );
}

const Figures = memo(function Figures({ parts, label }: { parts: MapParts; label: string }) {
  const { reading, layout, scale, say, theme } = parts;
  const { rows, columns, kind, whole } = reading;
  const { t } = say;
  const adds = kind === "total";
  const over = useMemo(() => inkOver(theme), [theme]);
  const inked = (value: number, row?: number) => INKS[over(scale.of(value, row))];
  /** What is added is not in the scale of its cells: it goes without a color behind. */
  const sumInk = (value: number) => (adds ? "" : inked(value));
  const end = `${FIGURE} pl-2 pr-card ${adds ? "text-right" : "text-center"}`;
  const cell = (found: Cell | null | undefined, x: number, y: number) => {
    if (found === undefined) return <td key={x} className="p-0" />;
    if (found === null) {
      return (
        <td key={x} className={`${IN_CELL} text-muted-foreground`}>
          <span aria-hidden="true">–</span>
          <span className="sr-only">{t("noValue")}</span>
        </td>
      );
    }
    const { value } = found;
    return (
      <td key={x} className={`${IN_CELL} ${inked(value, y)}`}>
        <Said text={layout.way?.(value) ?? null} full={say.amount(value)} />
      </td>
    );
  };
  const years = saidOnce(layout.heads.map(({ text, year }) => (text === "" ? undefined : year)));
  return (
    <table aria-label={label} className={TABLE}>
      <Widths layout={layout} count={columns.length} />
      <thead>
        {layout.bars > 0 ? (
          <tr className={BARS.row}>
            <th scope="row" className="p-0">
              <span className="sr-only">{say.figure}</span>
            </th>
            {columns.map(({ figure }, x) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the place across is its identity
              <td key={x} className="p-0">
                {figure === null ? null : <span className="sr-only">{say.sum(figure)}</span>}
              </td>
            ))}
            <td className="p-0" />
          </tr>
        ) : null}
        <tr className={layout.headClass}>
          <td className={layout.rowNames ? `${NAME} pb-1 align-bottom` : "p-0"}>
            {layout.rowNames && layout.columnNames ? layout.corner : null}
          </td>
          {layout.heads.map((head, x) => (
            <th
              // biome-ignore lint/suspicious/noArrayIndexKey: the place across is its identity
              key={x}
              scope="col"
              title={!layout.columnNames || head.text === head.full ? undefined : head.full}
              className={`numeric p-0 pb-1 text-center align-bottom text-caption font-regular text-muted-foreground ${layout.breaks ? "break-words hyphens-auto px-1 [hyphenate-limit-chars:10_4_4]" : "whitespace-nowrap"} ${head.loose ? "" : "max-w-0"}`}
            >
              {layout.columnNames ? (
                <Head head={head} year={years[x]} breaks={layout.breaks} />
              ) : (
                <span className="sr-only">{head.full}</span>
              )}
            </th>
          ))}
          {layout.byRow ? (
            <th
              scope="col"
              title={say.figure}
              className={`truncate py-0 pb-1 pl-2 align-bottom text-caption font-regular text-muted-foreground ${layout.barRoom > 0 ? "pr-card text-left" : adds ? "pr-card text-right" : "pr-card text-center"}`}
            >
              <Name text={say.figure} isSeen={layout.columnNames} />
            </th>
          ) : (
            <td className="p-0" />
          )}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ figure }, y) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the place down is its identity
          <tr key={y} className={layout.rowClass}>
            <th
              scope="row"
              title={layout.rowNames ? say.rows[y] : undefined}
              className={layout.rowNames ? NAME : "p-0"}
            >
              <Name text={say.rows[y] ?? ""} isSeen={layout.rowNames} />
            </th>
            {columns.map((_, x) => cell(reading.at(x, y), x, y))}
            <td className={`${end} ${figure === null ? "" : sumInk(figure)}`}>
              {layout.byRow && figure !== null ? (
                <Said text={layout.sumWay?.(figure) ?? null} full={say.sum(figure)} />
              ) : null}
            </td>
          </tr>
        ))}
        {layout.footed ? (
          <>
            {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: nothing in it takes the focus */}
            <tr aria-hidden="true" className={APART.row}>
              <td className="p-0" />
            </tr>
            <tr className={layout.rowClass}>
              <th scope="row" className={layout.rowNames ? NAME : "p-0"}>
                <Name text={say.figure} isSeen={layout.rowNames} />
              </th>
              {columns.map(({ figure }, x) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the place across is its identity
                <td key={x} className={`${IN_CELL} ${figure === null ? "" : sumInk(figure)}`}>
                  {figure === null ? null : (
                    <Said text={layout.footWay?.(figure) ?? null} full={say.sum(figure)} />
                  )}
                </td>
              ))}
              <td className={`${end} ${whole === null ? "" : sumInk(whole)}`}>
                {layout.byRow && whole !== null ? (
                  <Said text={layout.sumWay?.(whole) ?? null} full={say.sum(whole)} />
                ) : null}
              </td>
            </tr>
          </>
        ) : null}
      </tbody>
    </table>
  );
});

/** From the bottom of the head to the line its names are written on. */
const LINE = 8;

/**
 * The name of the column pointed at, when only some of them are written: the head of another one
 * may go over this one, and this one may have none.
 */
function ColumnName({ layout, x }: { layout: Layout; x: number }) {
  const { called, heads, start, each, top, head, bars, width } = layout;
  const own = called?.[x];
  if (!called || !own) return null;
  const spread = (at: number, wide: number) => {
    const half = wide / 2 + LINE / 2;
    const center = Math.min(width - half, Math.max(half, start + (at + 0.5) * each));
    return { center, from: center - half, to: center + half };
  };
  const { center, from, to } = spread(x, own.wide);
  // A name that would be seen in part under this one is not seen at all.
  const under = called
    .map(({ wide }, at) => (heads[at]?.text ? spread(at, wide) : null))
    .filter((one) => one !== null && one.from < to && one.to > from);
  const left = Math.min(from, ...under.map((one) => one?.from ?? from));
  const right = Math.max(to, ...under.map((one) => one?.to ?? to));
  return (
    <>
      <path
        d={plain({ x: left, y: bars, across: right - left, down: head })}
        className="fill-card"
      />
      <text
        data-heat-name=""
        x={center}
        y={top - LINE}
        textAnchor="middle"
        className="numeric fill-card-foreground text-caption font-emphasis"
      >
        {own.text}
      </text>
    </>
  );
}

const plain = ({ x, y, across, down }: Box) =>
  across > 0 && down > 0 ? `M${x} ${y}H${x + across}V${y + down}H${x}Z` : "";

/** What is not being looked at, a step behind; and what is, with its ring and its bars. */
function Pointed({
  parts,
  spot,
  test,
}: {
  parts: MapParts;
  spot: Spot | null;
  /** Which cells are told apart; `null`, those of the place pointed at. */
  test: ((cell: Cell) => boolean) | null;
}) {
  const { reading, layout, say } = parts;
  const { width, height, start, each, top, row } = layout;
  if (!spot) {
    if (!test) return null;
    const behind = reading.cells.filter((cell) => !test(cell));
    return (
      <Sheet layout={layout}>
        <path
          data-heat-veil=""
          d={behind.map(({ x, y }) => plain(cellBox(layout, x, y))).join("")}
          className="fill-card opacity-72"
        />
      </Sheet>
    );
  }
  const bars = barsOf(parts);
  const { x, y } = spot;
  const [left, right] = x === null ? [0, 0] : [start + x * each, start + (x + 1) * each];
  const [over, under] = y === null ? [0, 0] : [top + y * row, top + (y + 1) * row];
  const whole = { x: 0, y: 0, across: width, down: height };
  const sides =
    x === null
      ? [whole]
      : [
          { ...whole, across: left },
          { ...whole, x: right, across: width - right },
        ];
  const behind = sides.flatMap((side) =>
    y === null
      ? [side]
      : [
          { ...side, down: over },
          { ...side, y: under, down: height - under },
        ],
  );
  const column = x === null ? undefined : reading.columns[x];
  const line = y === null ? undefined : reading.rows[y];
  const shares = [
    layout.bars > 0 ? shareOf(column?.figure ?? null, largest(reading.columns).most) : null,
    layout.barRoom > 0 ? shareOf(line?.figure ?? null, largest(reading.rows).most) : null,
  ];
  const [columnShare = null, rowShare = null] = shares;
  return (
    <Sheet layout={layout}>
      <path data-heat-veil="" d={behind.map(plain).join("")} className="fill-card opacity-72" />
      {x === null || columnShare === null || column?.figure == null ? null : (
        <>
          {/* Over the bars there is one figure at a time: that of the tallest gives its place. */}
          <path d={plain({ ...whole, down: barOfColumn(layout, x, 1).y })} className="fill-card" />
          <path d={boxPath(barOfColumn(layout, x, columnShare), "top")} fill={bars.strong} />
          <BarLabel layout={layout} x={x} share={columnShare} text={say.sum(column.figure)} />
        </>
      )}
      {y === null || rowShare === null ? null : (
        <path d={boxPath(barOfRow(layout, y, rowShare), "right")} fill={bars.strong} />
      )}
      {x === null ? null : <ColumnName layout={layout} x={x} />}
      {x === null || y === null ? null : <Ring of="pointed" box={cellBox(layout, x, y)} />}
    </Sheet>
  );
}

const AIR = 8;

/** What is said of the place pointed at, at its corner: it does not cover its row nor its column. */
function CardAt({
  spot,
  layout,
  reading,
  children,
}: {
  spot: Spot;
  layout: Layout;
  reading: Reading;
  children: ReactNode;
}) {
  const card = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ right: boolean; under: boolean } | null>(null);
  const { width, height, start, end, each, top, row } = layout;
  const count = reading.columns.length;
  const x = spot.x ?? (spot.y === null ? 0 : count);
  const y = spot.y ?? 0;
  useLayoutEffect(() => {
    if (!card.current) return;
    const { offsetWidth, offsetHeight } = card.current;
    const [left, right] =
      spot.x === null
        ? [width - end, width - end]
        : [start + spot.x * each, start + (spot.x + 1) * each];
    const over = top + y * row;
    setPlace({
      right: spot.x !== null && right + AIR + offsetWidth <= width - AIR && left > 0,
      under: over + row + AIR + offsetHeight <= height || over < offsetHeight + AIR,
    });
  }, [spot, y, width, height, start, end, each, top, row]);
  const { right = true, under = true } = place ?? {};
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-2">
      <table className={TABLE}>
        <Widths layout={layout} count={count} />
        <tbody>
          {layout.bars > 0 ? <tr className={BARS.row} /> : null}
          <tr className={layout.headClass} />
          {reading.rows.slice(0, y).map((_, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows that only take their room
            <tr key={at} className={layout.rowClass} />
          ))}
          <tr className={layout.rowClass}>
            <td className="p-0" colSpan={x + 1} />
            <td className="relative p-0">
              <div
                ref={card}
                data-heat-card=""
                className={`${CARD} ${right ? "left-full ml-2" : "right-full mr-2"} ${under ? "top-full mt-2" : "bottom-full mb-2"} ${place ? "" : "invisible"}`}
              >
                {children}
              </div>
            </td>
            {x < count ? <td className="p-0" colSpan={count - x} /> : null}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export function HeatMap({
  parts,
  spot,
  test,
  onSpot,
  onPick,
  picks,
  label,
  card,
}: {
  parts: MapParts;
  spot: Spot | null;
  test: ((cell: Cell) => boolean) | null;
  onSpot: (spot: Spot | null) => void;
  onPick: (spot: Spot | null) => void;
  /** A click on a cell does something in the page. */
  picks: boolean;
  label: string;
  card: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const entrance = useContext(EntranceContext);
  // It is drawn once its room is measured: it was not there when the cell began.
  useLayoutEffect(() => {
    if (box.current) entrance?.late(box.current);
  }, [entrance]);
  const { layout, reading } = parts;
  const at = (event: MouseEvent<HTMLElement>) => {
    const place = event.currentTarget.getBoundingClientRect();
    return spotAt(layout, reading, {
      across: ((event.clientX - place.left) / (place.width || 1)) * layout.width,
      down: ((event.clientY - place.top) / (place.height || 1)) * layout.height,
    });
  };
  return (
    // A place is chosen with a click or a tap; the label says that with the keyboard it is not. It is
    // heard here and not on the drawing: what has not arrived yet is cut, and would not hear it.
    // biome-ignore lint/a11y/noStaticElementInteractions: see above
    // biome-ignore lint/a11y/useKeyWithClickEvents: see above
    <div
      ref={box}
      onPointerMove={(event) => onSpot(at(event))}
      onPointerDown={(event) => onSpot(at(event))}
      onPointerLeave={(event) => {
        // A finger that lifts has not stopped looking.
        if (event.pointerType !== "touch") onSpot(null);
      }}
      onClick={(event) => onPick(at(event))}
      className={`relative ${picks ? "cursor-pointer" : ""}`}
    >
      <div data-enter="line" data-heat-map="" className="relative">
        <Colors parts={parts} />
        <div className="relative">
          <Figures parts={parts} label={label} />
        </div>
        <Pointed parts={parts} spot={spot} test={test} />
      </div>
      {spot && card ? (
        <CardAt spot={spot} layout={layout} reading={reading}>
          {card}
        </CardAt>
      ) : null}
    </div>
  );
}

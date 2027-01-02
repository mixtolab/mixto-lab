/** The way lying down: a table where each line is a cause, its stretch and its figures. */
import { PICK_TARGET } from "@mixto/widgets-kit/control";
import { coordinate, stretch } from "@mixto/widgets-kit/outline";
import type { Room } from "@mixto/widgets-kit/parts/room";
import { ENDS, Figures, HEAD_TEXT, Heads, HOVER } from "@mixto/widgets-kit/parts/table";
import type { KeyboardEvent, ReactNode } from "react";
import { type Drawn, PICK, picks } from "./drawn";
import { figuresOf, type Lying, type Row, RULE, SECOND, sidesOf } from "./layout";
import { wayOf } from "./paint";
import type { Cause, Gathered, Inside, Subtotal } from "./path";
import { placeEnd, placeFigure, STRONGER } from "./place";
import type { Line } from "./say";
import { Band, END_FIGURE, EndRule, Point, Rule, Said, StartRule } from "./strokes";

/** The height of a drawing with a name in two lines, for each height of one. */
const TWO_LINES: Readonly<Record<string, string>> = {
  "h-6": "h-10.5",
  "h-6.5": "h-11",
  "h-7": "h-11.5",
  "h-7.5": "h-12",
  "h-8": "h-12.5",
  "h-9": "h-13.5",
};
/** How much of a line its stretch takes, and its corners. */
const THICK = 0.62;
const CORNER = 2.5;
/** In pixels: what did not move is still somewhere. */
const LEAST = 1.5;
const MARK_LINE = 16;
const LINE = "border-b-(length:--mx-border-thin)";
const CELL = `p-0 ${LINE}`;

export function LyingView({
  drawn,
  layout,
  room: { letters },
}: {
  drawn: Drawn;
  layout: Lying;
  room: Room;
}) {
  const { say, path, paints, theme, chosen, net, side, onFewer, onPick, onOpen } = drawn;
  const { columns, size, scale, long, linesIn, opens, headed, scrolls, rows } = layout;
  const caption = {
    ...letters.caption,
    widthOf: (text: string) => letters.caption.widthOf(text) * STRONGER,
  };
  const unit = theme.space;
  const { at, zero } = scale;
  const [from, to] = [at(path.start.value ?? 0), at(path.end.value ?? 0)];
  const none = at(0);
  const crossing = [...(path.compares ? [from, to] : []), ...(zero ? [none] : [])];

  const thick = Math.round(size.units * unit * THICK);
  const place = (height: number) => {
    const middle = height / 2;
    return { middle, top: middle - thick / 2, bottom: middle + thick / 2, end: height + RULE };
  };
  const bar = (one: number, other: number, top: number, bottom: number) => {
    const [left, right] = [Math.min(one, other), Math.max(one, other)];
    return stretch(left, Math.max(right, left + LEAST), top, bottom, {
      left: CORNER,
      right: CORNER,
    });
  };
  /** What goes behind every line: both ends, what is between them and zero. */
  const ground = (height: number): ReactNode => {
    const { end } = place(height);
    const [left, right] = [Math.min(from, to), Math.max(from, to)];
    return (
      <>
        {zero ? <Rule of="zero" d={`M${coordinate(none)} 0V${coordinate(end)}`} /> : null}
        {path.compares ? (
          <>
            {chosen.showBand ? <Band d={stretch(left, right, 0, end)} color={net} /> : null}
            <StartRule d={`M${coordinate(from)} 0V${coordinate(end)}`} long={end} />
            <EndRule d={`M${coordinate(to)} 0V${coordinate(end)}`} color={net} />
          </>
        ) : null}
      </>
    );
  };
  const links = (one: number, other: number, height: number): ReactNode => {
    if (!chosen.showLinks) return null;
    const { top, bottom, end } = place(height);
    return (
      <>
        <Rule of="link" d={`M${coordinate(one)} 0V${coordinate(top)}`} />
        <Rule of="link" d={`M${coordinate(other)} ${coordinate(bottom)}V${coordinate(end)}`} />
      </>
    );
  };
  /** One that goes back is uncovered from where it starts, as it goes. */
  const moving = (d: string, one: number, other: number, fill: string) => (
    <g transform={other < one ? `translate(${coordinate(one + other)} 0) scale(-1 1)` : undefined}>
      <path data-enter="line" d={d} fill={fill} />
    </g>
  );

  const cause = (step: Cause | Inside, height: number, isOpen = false): ReactNode => {
    const { top, bottom, middle } = place(height);
    const [one, other] = [at(step.from), at(step.to)];
    const color = paints[wayOf(step.delta)];
    const isFull =
      "kind" in step && (chosen.full === "all" || (chosen.full === "largest" && step.strong));
    const figure = placeFigure({
      text: figuresOf(step, say),
      letter: caption,
      from: one,
      to: other,
      full: isFull && !isOpen,
      lines: crossing,
      long,
    });
    const [x1, x2] = [coordinate(one), coordinate(other)];
    return (
      <>
        {isOpen ? (
          <>
            {chosen.showLinks ? (
              <Rule of="link" d={`M${x1} 0V${coordinate(height + RULE)}`} />
            ) : null}
            <path
              data-bracket=""
              d={`M${x1} ${coordinate(middle - 4)}v8M${x1} ${coordinate(middle)}H${x2}m0 -4v8`}
              fill="none"
              stroke={color.full}
              className="stroke-(length:--mx-stroke-line)"
            />
          </>
        ) : (
          <>
            {links(one, other, height)}
            {step.delta === 0
              ? null
              : moving(
                  bar(one, other, top, bottom),
                  one,
                  Math.abs(other - one) < LEAST ? one + LEAST : other,
                  isFull ? color.full : color.soft,
                )}
          </>
        )}
        <Said x={figure.x} y={middle} fill={figure.inside ? paints.over(color.full) : undefined}>
          {figure.text}
        </Said>
      </>
    );
  };

  const gathered = (step: Gathered, height: number): ReactNode => {
    const { top, bottom, middle } = place(height);
    const sides = sidesOf(step, say);
    const both = sides.up !== null && sides.down !== null;
    const [one, other] = [at(step.from), at(step.to)];
    const peak = both ? at(step.from + step.up) : sides.up === null ? one : other;
    const beside = (text: string) =>
      placeFigure({
        text,
        letter: caption,
        from: Math.min(one, other),
        to: Math.max(one, other, peak),
        full: false,
        lines: crossing,
        long,
      });
    const told = beside(figuresOf(step, say));
    // With no room for both, what they come to: a figure over its own stretch is not read.
    const figure = told.fits ? told : beside(say.moved(step.delta));
    return (
      <>
        {links(one, other, height)}
        {sides.up !== null ? (
          <g className={side === "down" ? "opacity-40" : undefined}>
            {moving(bar(one, peak, top, both ? middle - 0.5 : bottom), one, peak, paints.up.soft)}
          </g>
        ) : null}
        {sides.down !== null ? (
          <g className={side === "up" ? "opacity-40" : undefined}>
            {moving(
              bar(peak, other, both ? middle + 0.5 : top, bottom),
              peak,
              other,
              paints.down.soft,
            )}
          </g>
        ) : null}
        <Said x={figure.x} y={middle}>
          {figure.text}
        </Said>
      </>
    );
  };

  /** What there is at a point of the way: a bar from zero or, without zero, a point. */
  const level = (value: number, text: string, height: number, color: string | null): ReactNode => {
    const { top, bottom, middle } = place(height);
    const x = at(value);
    const figure = placeEnd({
      text,
      letter: letters.small,
      at: x,
      zero: zero ? none : null,
      long,
    });
    const fill = color ?? paints.quiet;
    return (
      <>
        {zero ? (
          value === 0 ? null : (
            <path data-level="" data-enter="line" d={bar(none, x, top, bottom)} fill={fill} />
          )
        ) : (
          <Point x={x} y={middle} color={color} surface={theme.background} />
        )}
        <Said
          x={figure.x}
          y={middle}
          letter={END_FIGURE}
          fill={figure.inside ? paints.over(fill) : undefined}
        >
          {figure.text}
        </Said>
      </>
    );
  };
  const subtotal = (step: Subtotal, height: number): ReactNode => {
    const { top, bottom, end } = place(height);
    const x = coordinate(at(step.to));
    return (
      <>
        {chosen.showLinks ? (
          <Rule
            of="link"
            d={`M${x} 0V${coordinate(top)}M${x} ${coordinate(bottom)}V${coordinate(end)}`}
          />
        ) : null}
        {level(step.to, say.level(step.to), height, null)}
      </>
    );
  };

  const draw = (row: Row, height: number): ReactNode => {
    const { middle, end, top } = place(height);
    switch (row.kind) {
      case "start":
        return (
          <>
            {zero ? <Rule of="zero" d={`M${coordinate(none)} 0V${coordinate(end)}`} /> : null}
            <StartRule
              d={`M${coordinate(from)} ${coordinate(middle)}V${coordinate(end)}`}
              long={end - middle}
            />
            {level(path.start.value ?? 0, say.level(path.start.raw), height, null)}
          </>
        );
      case "end":
        return (
          <>
            {zero ? <Rule of="zero" d={`M${coordinate(none)} 0V${coordinate(height)}`} /> : null}
            {path.compares ? (
              <EndRule d={`M${coordinate(to)} 0V${coordinate(middle)}`} color={net} />
            ) : chosen.showLinks ? (
              <Rule of="link" d={`M${coordinate(to)} 0V${coordinate(top)}`} />
            ) : null}
            {level(path.end.value ?? 0, say.level(path.end.raw), height, net)}
          </>
        );
      case "fewer":
        return (
          <>
            {ground(height)}
            {chosen.showLinks ? (
              <Rule of="link" d={`M${coordinate(to)} 0V${coordinate(end)}`} />
            ) : null}
          </>
        );
      case "inside":
        return (
          <>
            {ground(height)}
            {cause(row.one, height)}
          </>
        );
      case "step":
        return (
          <>
            {ground(height)}
            {row.step.kind === "subtotal"
              ? subtotal(row.step, height)
              : row.step.kind === "gathered"
                ? gathered(row.step, height)
                : cause(row.step, height, row.open)}
          </>
        );
    }
  };

  const lineOf = (row: Row): Line | null =>
    row.kind === "step" ? row.step : row.kind === "inside" ? row.one : null;
  const nameOf = (row: Row): string => {
    if (row.kind === "start") return say.start;
    if (row.kind === "end") return say.end;
    if (row.kind === "fewer") return say.of.t("fewer");
    return say.name(row.kind === "step" ? row.step : row.one);
  };
  /** What is heard of a drawing; what its figures say is already in the line. */
  const spoken = (row: Row): string => {
    if (row.kind === "start") return say.level(path.start.raw);
    if (row.kind === "end") return say.level(path.end.raw);
    const line = lineOf(row);
    if (line === null) return "";
    return "kind" in line && line.kind === "subtotal" ? say.level(line.to) : figuresOf(line, say);
  };

  const lineFor = (row: Row, place: number): ReactNode => {
    const name = nameOf(row);
    const lines = linesIn(name);
    const isTwo = lines.length > 1;
    const height = (size.units + (isTwo ? SECOND : 0)) * unit;
    const line = lineOf(row);
    const step = row.kind === "step" ? row.step : null;
    const isEnd = row.kind === "start" || row.kind === "end";
    const isStrong = isEnd || step?.kind === "subtotal";
    const isOut =
      side !== null &&
      line !== null &&
      !("kind" in line && line.kind !== "cause") &&
      wayOf(line.delta) !== side;
    /** Whoever does not see it hears it whole, also when it is cut. */
    const whole = lines.join(" ") === name ? undefined : name;
    const text = (
      <>
        {lines.map((one, at) => (
          <span key={one} className="block">
            {at < lines.length - 1 ? `${one} ` : one}
          </span>
        ))}
      </>
    );
    const isGathered = step?.kind === "gathered" && step.opens;
    const isFolded = step?.kind === "subtotal" && step.folded > 0;
    const inside = step?.kind === "cause" && drawn.canOpen(step);
    const isPicked =
      row.kind === "inside"
        ? row.one.one !== null
        : step?.kind === "cause" && step.part.row !== null;
    const isChosen = line !== null && drawn.isChosen(line);
    const pressed = row.kind === "fewer" || isGathered || isFolded ? undefined : isChosen;
    return (
      <tr
        key={line?.key ?? row.kind}
        data-wide=""
        data-line={line?.key ?? row.kind}
        data-part={
          step?.kind === "cause" ? step.part.key : step?.kind === "gathered" ? "rest" : undefined
        }
        data-inner={row.kind === "inside" ? (row.one.one?.key ?? undefined) : undefined}
        data-told={line !== null && drawn.isTold(line) ? "" : undefined}
        data-chosen={isChosen ? "" : undefined}
        data-enter="column"
        data-enter-at={coordinate(place / Math.max(1, rows.length - 1))}
        className={`${line === null && row.kind !== "fewer" ? "relative" : HOVER} ${ENDS} ${isOut ? "opacity-40" : ""}`}
      >
        <th
          scope="row"
          className={`${row.kind === "end" ? "p-0" : CELL} text-left whitespace-nowrap ${isStrong ? "font-strong" : "font-regular"} ${row.kind === "inside" || row.kind === "fewer" ? "text-muted-foreground" : ""}`}
        >
          <span className="flex items-center">
            {opens && !isEnd ? (
              <span className="flex w-4 shrink-0 items-center">
                {inside ? (
                  <button
                    type="button"
                    data-opens=""
                    aria-expanded={row.kind === "step" && row.open}
                    aria-label={say.of.t("inside", { name })}
                    onClick={() => step && onOpen(step)}
                    className="relative z-1 -ml-1 flex size-5 focus-visible:-outline-offset-(--mx-border-focus-width) cursor-pointer items-center justify-center rounded-theme-small border-0 bg-transparent p-0 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <Arrow open={row.kind === "step" && row.open} />
                  </button>
                ) : isGathered || isFolded ? (
                  <span className="text-muted-foreground">
                    <Arrow open={false} />
                  </span>
                ) : null}
              </span>
            ) : null}
            {row.kind === "fewer" ? (
              <button
                type="button"
                data-pick=""
                aria-label={whole}
                aria-expanded
                onClick={onFewer}
                className={PICK_TARGET}
              >
                {text}
              </button>
            ) : step && (isGathered || isFolded) ? (
              <button
                type="button"
                data-pick=""
                aria-label={whole}
                aria-expanded={false}
                onClick={() => onOpen(step)}
                className={PICK_TARGET}
              >
                {text}
              </button>
            ) : line !== null && (isPicked || inside) ? (
              <button
                type="button"
                data-pick=""
                aria-label={whole}
                aria-pressed={isPicked ? pressed : undefined}
                aria-expanded={inside ? row.kind === "step" && row.open : undefined}
                onClick={() => onPick(line)}
                className={`${PICK_TARGET} no-underline!`}
              >
                {text}
              </button>
            ) : (
              <span>{text}</span>
            )}
          </span>
        </th>
        <td className={`${row.kind === "end" ? "p-0" : CELL} w-full`}>
          <div className="pl-2">
            <svg
              role={spoken(row) === "" ? undefined : "img"}
              aria-hidden={spoken(row) === "" ? true : undefined}
              aria-label={spoken(row) || undefined}
              viewBox={`0 0 ${coordinate(long)} ${coordinate(height)}`}
              preserveAspectRatio="xMinYMid meet"
              className={`block w-full overflow-visible ${isTwo ? (TWO_LINES[size.row] ?? size.row) : size.row}`}
            >
              {draw(row, height)}
            </svg>
          </div>
        </td>
        {line === null ? (
          columns.map(({ key }) => <td key={key} className={row.kind === "end" ? "p-0" : CELL} />)
        ) : (
          <Figures columns={columns} one={line} say={say} />
        )}
      </tr>
    );
  };

  const ending = rows.length - 1;
  const last = rows[ending];
  return (
    <div
      className={`absolute inset-0 min-h-0 min-w-0 ${scrolls ? "overflow-y-auto overscroll-contain" : ""}`}
    >
      <table
        aria-label={drawn.label}
        onKeyDown={(event) => {
          const step = onKey(event);
          if (step === null) return;
          const row = rows.find((one) => one.kind === "step" && one.step.key === step.key);
          const isOpen = row?.kind === "step" && row.open;
          if (row?.kind !== "step" || isOpen === step.opens || !drawn.canOpen(row.step)) return;
          event.preventDefault();
          onOpen(row.step);
        }}
        className="w-full border-separate border-spacing-0 text-body"
      >
        <thead className={headed ? (scrolls ? "sticky top-0 z-2 bg-card" : undefined) : "sr-only"}>
          <Heads
            columns={columns}
            sortBy={(name) => name}
            before={
              <th scope="col" className={`${HEAD_TEXT} ${LINE} text-left`}>
                <span className={headed && layout.titled ? undefined : "sr-only"}>
                  {say.of.part}
                </span>
              </th>
            }
            title={
              <>
                <span className="sr-only">{say.t(path.compares ? "change" : "step")}</span>
                {headed && chosen.showScale ? (
                  <div className="pl-2">
                    <Marks layout={layout} drawn={drawn} letters={letters} />
                  </div>
                ) : null}
              </>
            }
            sorting={null}
            sorts={{}}
            wide
          />
        </thead>
        <tbody>{rows.slice(0, ending).map(lineFor)}</tbody>
        {last ? (
          <tfoot
            className={
              scrolls
                ? "sticky bottom-0 z-2 bg-card [&>tr>*]:border-t-(length:--mx-border-thin) [&>tr>*]:border-t-border-strong"
                : undefined
            }
          >
            {lineFor(last, ending)}
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}

/** The marks of the scale, over the drawings: the ones that go whole. */
function Marks({
  layout: { scale, long },
  drawn: { say },
  letters: { caption },
}: {
  layout: Lying;
  drawn: Drawn;
  letters: Room["letters"];
}) {
  const write = say.marks(scale.marks);
  return (
    <svg
      aria-hidden="true"
      data-scale=""
      viewBox={`0 0 ${coordinate(long)} ${MARK_LINE}`}
      preserveAspectRatio="xMinYMid meet"
      className="block h-4 w-full"
    >
      {scale.marks.map((mark) => {
        const text = write(mark);
        const wide = caption.widthOf(text);
        const x = scale.at(mark) - wide / 2;
        return x < 0 || x + wide > long ? null : (
          <text
            key={mark}
            x={coordinate(x)}
            y={MARK_LINE / 2}
            dominantBaseline="central"
            className="numeric fill-muted-foreground text-caption"
          >
            {text}
          </text>
        );
      })}
    </svg>
  );
}

const Arrow = ({ open }: { open: boolean }) => (
  <svg
    viewBox="0 0 12 12"
    aria-hidden="true"
    className={`size-3 transition-transform ${open ? "rotate-90" : ""}`}
  >
    <path
      d="M4.5 2.5 8 6 4.5 9.5"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="stroke-current stroke-(length:--mx-stroke-spark)"
    />
  </svg>
);

/**
 * With the arrows it goes up and down the lines, and what has something inside is opened and closed.
 * Returns what has to be opened or closed, if that is what was asked.
 */
function onKey(
  event: KeyboardEvent<HTMLTableElement>,
): { readonly key: string; readonly opens: boolean } | null {
  const { target, currentTarget, key } = event;
  if (!(target instanceof HTMLElement) || !target.matches(PICK)) return null;
  if (key === "ArrowDown" || key === "ArrowUp") {
    const all = picks(currentTarget);
    all[all.indexOf(target) + (key === "ArrowDown" ? 1 : -1)]?.focus();
    event.preventDefault();
    return null;
  }
  if (key !== "ArrowRight" && key !== "ArrowLeft") return null;
  const line = target.closest("tr")?.dataset.line;
  return line === undefined ? null : { key: line, opens: key === "ArrowRight" };
}

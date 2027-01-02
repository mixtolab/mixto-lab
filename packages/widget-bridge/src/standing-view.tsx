/** The way standing: each step beside the other one, for dates and for whoever wants it like that. */
import { block, coordinate, stretch } from "@mixto/widgets-kit/outline";
import { type Letter, letterClass, type Room } from "@mixto/widgets-kit/parts/room";
import type { KeyboardEvent, ReactNode } from "react";
import { type Drawn, picks } from "./drawn";
import { figuresOf, type Standing, sidesOf } from "./layout";
import { wayOf } from "./paint";
import type { Step } from "./path";
import { STRONGER } from "./place";
import { Band, END_FIGURE, EndRule, FIGURE, Point, Rule, Said, StartRule } from "./strokes";

/** In pixels: between a figure and what it is of, and how near to a line it cannot be. */
const AWAY = 9;
const NEAR = 8;
const LEAST = 1.5;
const CORNER = 2.5;
const AFTER_FLOOR = 4;

export function StandingView({
  drawn,
  layout: { steps, end, each, thick, names, lines, figures, moved, floor, width, height, scale },
  room: { letters },
}: {
  drawn: Drawn;
  layout: Standing;
  room: Room;
}) {
  const { say, path, paints, theme, chosen, net, side, onPick, onOpen, canOpen } = drawn;
  const { caption, small } = letters;
  const at = (value: number) => floor - scale.at(value);
  const [from, to] = [path.start.value ?? 0, path.end.value ?? 0];
  const [y1, y2, none] = [at(from), at(to), at(0)];
  const first = path.compares ? end : 0;
  const half = thick / 2;
  /** Its figure, never over the line of an end. */
  const clear = (y: number, up: boolean) =>
    !path.compares
      ? y
      : [y1, y2, y1].reduce(
          (place, line) => (Math.abs(place - line) < NEAR ? line + (up ? -AWAY : AWAY) : place),
          y,
        );
  const centered = (text: string, middle: number, letter: Letter, by = 1) =>
    Math.max(
      0,
      Math.min(middle - (letter.widthOf(text) * by) / 2, width - letter.widthOf(text) * by),
    );
  const figure = (text: string, middle: number, y: number, up: boolean) => (
    <Said x={centered(text, middle, caption, STRONGER)} y={clear(y, up)}>
      {text}
    </Said>
  );
  const foot = (lines: readonly string[], middle: number, strong: boolean) =>
    lines.map((text, turn) => (
      <text
        key={text}
        x={coordinate(centered(text, middle, caption, strong ? STRONGER : 1))}
        y={coordinate(floor + AFTER_FLOOR + caption.line * (turn + 0.5))}
        dominantBaseline="central"
        className={
          strong ? `${FIGURE} fill-foreground` : `${letterClass("caption")} fill-muted-foreground`
        }
      >
        {text}
      </text>
    ));
  /** What goes down is uncovered from above, as it goes. */
  const moving = (left: number, right: number, one: number, other: number, fill: string) => {
    const [top, bottom] = [Math.min(one, other), Math.max(one, other)];
    return (
      <path
        d={block(left, right, top, Math.max(bottom, top + LEAST), { top: CORNER, bottom: CORNER })}
        fill={fill}
      />
    );
  };

  const shape = (step: Step, middle: number): ReactNode => {
    const [one, other] = [at(step.from), at(step.to)];
    if (step.kind === "subtotal") {
      const up = step.to >= 0;
      return (
        <>
          {moving(middle - half, middle + half, none, other, paints.quiet)}
          {figure(say.level(step.to), middle, up ? other - AWAY : other + AWAY, up)}
        </>
      );
    }
    if (step.kind === "gathered") {
      const sides = sidesOf(step, { moved });
      const both = sides.up !== null && sides.down !== null;
      const peak = both ? at(step.from + step.up) : sides.up === null ? one : other;
      const low = Math.max(one, other);
      return (
        <>
          {sides.up !== null ? (
            <g className={side === "down" ? "opacity-40" : undefined}>
              {moving(
                middle - half,
                both ? middle - 0.5 : middle + half,
                one,
                peak,
                paints.up.soft,
              )}
              {figure(sides.up, middle, peak - AWAY, true)}
            </g>
          ) : null}
          {sides.down !== null ? (
            <g className={side === "up" ? "opacity-40" : undefined}>
              {moving(
                both ? middle + 0.5 : middle - half,
                middle + half,
                peak,
                other,
                paints.down.soft,
              )}
              {figure(sides.down, middle, low + AWAY, false)}
            </g>
          ) : null}
          {sides.up === null && sides.down === null
            ? figure(moved(0), middle, one - AWAY, true)
            : null}
        </>
      );
    }
    const color = paints[wayOf(step.delta)];
    const isFull = chosen.full === "all" || (chosen.full === "largest" && step.strong);
    const up = step.delta >= 0;
    return (
      <>
        {step.delta === 0
          ? null
          : moving(middle - half, middle + half, one, other, isFull ? color.full : color.soft)}
        {figure(moved(step.delta), middle, other + (up ? -AWAY : AWAY), up)}
      </>
    );
  };

  /** Both ends: a bar from zero or, without zero, the point of its line. */
  const ending = (
    value: number,
    text: string,
    name: string,
    middle: number,
    color: string | null,
  ) => {
    const y = at(value);
    const under = scale.zero ? value < 0 : color === null ? from <= to : to < from;
    return (
      <g
        data-end={color === null ? "start" : "end"}
        data-enter="column"
        data-enter-at={color === null ? "0" : "1"}
      >
        {scale.zero ? (
          value === 0 ? null : (
            moving(middle - half, middle + half, none, y, color ?? paints.quiet)
          )
        ) : (
          <Point x={middle} y={y} color={color} surface={theme.background} />
        )}
        <Said
          x={centered(text, middle, small)}
          y={y + (under ? 1 : -1) * (AWAY + 3)}
          letter={END_FIGURE}
        >
          {text}
        </Said>
        {foot([name], middle, true)}
      </g>
    );
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: it is a drawing, and what is in it is touched
    <svg
      role="group"
      aria-label={drawn.label}
      data-standing=""
      viewBox={`0 0 ${coordinate(width)} ${coordinate(height)}`}
      preserveAspectRatio="xMinYMin meet"
      onKeyDown={onKey}
      className="absolute inset-0 block size-full touch-manipulation overflow-visible px-card"
    >
      {scale.zero ? <Rule of="zero" d={`M0 ${coordinate(none)}H${coordinate(width)}`} /> : null}
      {path.compares ? (
        <>
          {chosen.showBand ? (
            <Band d={stretch(0, width, Math.min(y1, y2), Math.max(y1, y2))} color={net} />
          ) : null}
          <StartRule d={`M0 ${coordinate(y1)}H${coordinate(width)}`} long={width} />
          <EndRule d={`M0 ${coordinate(y2)}H${coordinate(width)}`} color={net} />
        </>
      ) : null}
      {steps.map((step, place) => {
        const left = first + place * each;
        const middle = left + each / 2;
        const opens = step.kind !== "cause" && canOpen(step);
        const isPicked = step.kind === "cause" && step.part.row !== null;
        const isTouched = opens || isPicked;
        const act = () => (opens ? onOpen(step) : onPick(step));
        const name = say.name(step);
        const isChosen = drawn.isChosen(step);
        const isOut = side !== null && step.kind === "cause" && wayOf(step.delta) !== side;
        const said = step.kind === "subtotal" ? say.level(step.to) : figuresOf(step, say);
        const now = figures?.[place];
        const next = Math.min(middle + each - half, width);
        return (
          // biome-ignore lint/a11y/noStaticElementInteractions: with something to do it is a button
          <g
            key={step.key}
            role={isTouched ? "button" : "img"}
            tabIndex={isTouched ? 0 : undefined}
            data-pick={isTouched ? "" : undefined}
            data-line={step.key}
            data-part={
              step.kind === "cause" ? step.part.key : step.kind === "gathered" ? "rest" : undefined
            }
            data-chosen={isChosen ? "" : undefined}
            aria-label={`${name}: ${said}`}
            aria-current={isPicked && isChosen ? true : undefined}
            onClick={isTouched ? act : undefined}
            onKeyDown={
              isTouched
                ? (event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    act();
                  }
                : undefined
            }
            data-enter="column"
            data-enter-at={coordinate((place + 1) / (steps.length + 1))}
            className={`group outline-none ${isTouched ? "cursor-pointer" : ""} ${isOut ? "opacity-40" : ""}`}
          >
            {/* What is pointed at or chosen, from the top to its name. */}
            <rect
              x={coordinate(left)}
              y={0}
              width={coordinate(each)}
              height={coordinate(height)}
              rx={4}
              className={`stroke-transparent stroke-(length:--mx-stroke-line) group-hover:fill-muted/60 group-focus-visible:stroke-ring ${isChosen ? "fill-primary/10" : drawn.isTold(step) ? "fill-muted/60" : "fill-transparent"}`}
            />
            {chosen.showLinks && (place < steps.length - 1 || path.compares || scale.zero) ? (
              <Rule
                of="link"
                d={`M${coordinate(middle + half)} ${coordinate(at(step.to))}H${coordinate(next)}`}
              />
            ) : null}
            {shape(step, middle)}
            {foot(names[place] ?? [], middle, step.kind === "subtotal")}
            {now ? (
              <text
                x={coordinate(centered(now, middle, caption))}
                y={coordinate(floor + AFTER_FLOOR + caption.line * (lines + 0.5))}
                dominantBaseline="central"
                className={`${letterClass("caption")} fill-foreground`}
              >
                {now}
              </text>
            ) : null}
          </g>
        );
      })}
      {path.compares ? ending(from, say.level(path.start.raw), say.start, end / 2, null) : null}
      {ending(to, say.level(path.end.raw), say.end, width - end / 2, net)}
    </svg>
  );
}

/** From one to the next with the arrows, as in the table. */
function onKey(event: KeyboardEvent<SVGSVGElement>) {
  const { key, target, currentTarget } = event;
  if (key !== "ArrowRight" && key !== "ArrowLeft") return;
  const all = picks(currentTarget);
  const place = target instanceof SVGElement ? all.indexOf(target) : -1;
  if (place < 0) return;
  event.preventDefault();
  all[place + (key === "ArrowRight" ? 1 : -1)]?.focus();
}

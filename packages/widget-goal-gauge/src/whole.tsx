/**
 * A goal in one piece (ADR 0367): a bar or half a circle with what is done, what the pace adds and
 * what is missing. Both split the same whole: the goal or, if more is done or will be, all of it.
 */
import { countUp } from "@mixto/widgets-kit/entrance";
import { FIGURE_OF_PIECE, Figure } from "@mixto/widgets-kit/figure";
import { Layer } from "@mixto/widgets-kit/plot-canvas";
import { type Named, Names } from "./facts";
import type { GoalOptions } from "./options";
import type { Reading } from "./read";
import {
  BOX,
  type BoxKind,
  BoxMark,
  EVEN_LINE,
  EXTRA,
  extraOf,
  GOAL_MARK,
  type Hue,
  LEFT_DASH,
  LEFT_LINE,
  SOFT,
} from "./samples";
import type { Sayer } from "./say";
import { ARC_HEIGHT, ARC_WIDTH, markOnArc, sector, stretch } from "./shape";

type Known = Exclude<Reading, { kind: "none" }>;

/** How a goal is split. Each part starts where the one before ends. */
export interface Parts {
  /** What all of it is. */
  readonly all: number;
  readonly goal: number;
  readonly done: number;
  /** Where the pace gets to; `null`, it adds nothing or it is not known. */
  readonly close: number | null;
  /** What was expected by now, if it is shown. */
  readonly even: number | null;
}

export function partsOf(reading: Known, { showPace }: GoalOptions): Parts {
  const { done, goal } = reading.of;
  const run = reading.kind === "run" ? reading.of : null;
  const estimate = run?.estimate?.close ?? null;
  const close = estimate !== null && estimate > done ? estimate : null;
  const even =
    showPace && run && run.passed < run.count ? (run.even[run.passed - 1] ?? null) : null;
  return { all: Math.max(goal, done, close ?? 0), goal, done: Math.max(0, done), close, even };
}

interface PartName extends Named {
  readonly kind: BoxKind;
  readonly from: number;
}

/** What each part is called and how much it is, with where it starts. */
export function namesOf(
  { goal, done, close }: Parts,
  { of: { share } }: Known,
  say: Sayer,
  { target }: GoalOptions,
): readonly PartName[] {
  const { t } = say;
  const names: PartName[] = [
    { key: "done", kind: "done", name: t("soFar"), figure: say.share(share), from: 0 },
  ];
  const reach = Math.min(close ?? 0, Math.max(goal, done));
  if (close !== null && done < goal) {
    names.push({
      key: "soon",
      kind: "soon",
      name: t("atPace"),
      figure: say.gap(reach - done),
      from: done,
    });
  }
  const most = Math.max(done, close ?? 0);
  if (most > goal) {
    names.push({
      key: "extra",
      kind: "extra",
      name: t(done > goal ? "extra" : "wouldExceed", { target }),
      figure: say.distance(most - goal),
      from: goal,
    });
  } else if (most < goal) {
    names.push({
      key: "left",
      kind: "left",
      name: t(close === null ? "left" : "wouldLeave", { target }),
      figure: say.distance(goal - most),
      from: most,
    });
  }
  return names;
}

/** What an even pace would have by now, if it is marked. */
export const evenName = ({ even }: Parts, { t, amount }: Sayer): readonly Named[] =>
  even === null ? [] : [{ key: "even", kind: "even", name: t("evenBy", { amount: amount(even) }) }];

/** The goal beside the arc, by the name it was given: there, its mark goes without a text. */
export const goalNamed = ({ goal }: Parts, say: Sayer, chosen: GoalOptions): readonly Named[] =>
  chosen.goalName === "" ? [] : [{ key: "goal", kind: "goal", name: say.goal(goal) }];

const BAR = { top: 22, bottom: 54, height: 62, corner: 6 } as const;
/** Where the names go under the bar, and how much each one takes besides its text. */
const NAMES_AT = 80;
const NAMES_HEIGHT = 88;
const SAMPLE = 16;
const BETWEEN = 14;

export function Band({
  parts,
  names,
  across: width,
  hue,
  chosen,
  say,
  widthOf,
}: {
  parts: Parts;
  /** `null`: what each part is, is said somewhere else. */
  names: ReturnType<typeof namesOf> | null;
  across: number;
  hue: Hue;
  chosen: GoalOptions;
  say: Sayer;
  widthOf: (text: string) => number;
}) {
  const { all, goal, done, close, even } = parts;
  const { top, bottom, corner } = BAR;
  const x = (value: number) => (value / all) * width;
  const goalX = x(goal);
  const over = Math.max(done, close ?? 0) > goal;
  const [solid, soon] = [Math.min(done, goal), Math.min(close ?? 0, goal)];
  const text = say.goal(goal);
  const atLeft = goalX > widthOf(text) + BETWEEN;
  const wide = (names ?? []).map(({ name, figure = "" }) => widthOf(`${name} ${figure}`) + SAMPLE);
  /** Each name goes under its part when none covers the next one. */
  const placed =
    names?.every(({ from }, at) => {
      const next = names[at + 1];
      return x(from) + (wide[at] ?? 0) + BETWEEN <= (next ? x(next.from) : width + BETWEEN);
    }) ?? false;
  const size = { across: width, down: placed ? NAMES_HEIGHT : BAR.height };
  const ends = (to: number) => ({ right: to >= all ? corner : 0 });
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="relative">
        {/* It holds the room of the layers over it. */}
        <svg aria-hidden="true" viewBox={`0 0 ${width} ${size.down}`} className="block w-full" />
        <Layer size={size}>
          <path
            d={stretch(0.5, goalX - 0.5, top + 0.5, bottom - 0.5, {
              left: corner,
              right: over ? 0 : corner,
            })}
            strokeDasharray={LEFT_DASH}
            className={LEFT_LINE}
          />
          <text
            x={atLeft ? goalX : goalX + 6}
            y={top - 8}
            textAnchor={atLeft ? "end" : "start"}
            className="numeric fill-foreground text-caption font-emphasis"
          >
            {text}
          </text>
        </Layer>
        <Layer size={size} arrives="line">
          {/* What is under a color that lets it through: the outline of what is missing would show. */}
          <path
            d={stretch(0, x(Math.max(solid, soon)), top, bottom, { left: corner })}
            className="fill-card"
          />
          {close !== null && done < goal ? (
            <path
              d={stretch(x(done), x(soon), top, bottom, {
                left: done === 0 ? corner : 0,
                right: ends(soon).right,
              })}
              className={`${hue.fill} ${SOFT}`}
            />
          ) : null}
          <path
            d={stretch(0, x(solid), top, bottom, { left: corner, right: ends(solid).right })}
            className={hue.fill}
          />
          {over ? (
            <path
              d={stretch(goalX, x(Math.max(done, close ?? 0)), top, bottom, { right: corner })}
              className={`${extraOf(chosen)} ${EXTRA}`}
            />
          ) : null}
          {[0.25, 0.5, 0.75].map((part) => (
            <path
              key={part}
              d={`M${goalX * part} ${top}V${bottom}`}
              className="stroke-card/45 stroke-(length:--mx-border-thin)"
            />
          ))}
        </Layer>
        <Layer size={size}>
          {even === null || names === null ? null : (
            <>
              <path
                d={`M${x(even)} ${top - 4}V${bottom + 4}`}
                className="stroke-(length:--spacing) stroke-card"
              />
              <path d={`M${x(even)} ${top - 4}V${bottom + 4}`} className={EVEN_LINE} />
            </>
          )}
          <path d={`M${goalX - 1} ${top - 5}V${bottom + 5}`} className={GOAL_MARK} />
          {placed && names
            ? names.map(({ key, kind, name, figure, from }) => (
                <g key={key}>
                  <g transform={`translate(${x(from)} ${NAMES_AT - BOX + 1})`}>
                    <BoxMark kind={kind} hue={hue} chosen={chosen} />
                  </g>
                  <text
                    x={x(from) + SAMPLE}
                    y={NAMES_AT}
                    className="numeric fill-muted-foreground text-caption"
                  >
                    {name} <tspan className="fill-foreground font-emphasis">{figure}</tspan>
                  </text>
                </g>
              ))
            : null}
        </Layer>
      </div>
      {names === null ? null : (
        <Names
          names={[...(placed ? [] : names), ...evenName(parts, say)]}
          hue={hue}
          chosen={chosen}
        />
      )}
    </div>
  );
}

/** How wide a figure may be to be written whole inside the arc. */
const INSIDE = 60;

const ARC = { across: ARC_WIDTH, down: ARC_HEIGHT } as const;
/** What the arc takes of its cell, with the air beside it. */
export const ARC_ROOM = ARC_WIDTH + 40;

export function Arc({
  parts,
  reading,
  hue,
  chosen,
  say,
  widthOf,
}: {
  parts: Parts;
  reading: Known;
  hue: Hue;
  chosen: GoalOptions;
  say: Sayer;
  widthOf: (text: string) => number;
}) {
  const { all, goal, done, close, even } = parts;
  const at = (value: number) => value / all;
  const most = Math.max(done, close ?? 0);
  const amount = say.amount(reading.of.done);
  const percent = say.share(reading.of.share);
  // Inside the arc a long figure would touch it: then its share goes large, and it goes under.
  const whole = chosen.lead === "value" && widthOf(amount) <= INSIDE;
  const count = whole
    ? countUp(reading.of.done, (value) => say.amount(Number(value)))
    : countUp(reading.of.share, (value) => say.share(Number(value)));
  return (
    <div className="relative w-58 max-w-full shrink-0">
      <svg aria-hidden="true" viewBox={`0 0 ${ARC_WIDTH} ${ARC_HEIGHT}`} className="block w-full" />
      <Layer size={ARC}>
        <path d={sector(0, 1)} className="fill-chart-track" />
      </Layer>
      <Layer size={ARC} arrives="line">
        {close !== null && done < goal ? (
          <path d={sector(at(done), at(Math.min(close, goal)))} className={`${hue.fill} ${SOFT}`} />
        ) : null}
        <path d={sector(0, at(Math.min(done, goal)))} className={hue.fill} />
        {most > goal ? (
          <path d={sector(at(goal), at(most))} className={`${extraOf(chosen)} ${EXTRA}`} />
        ) : null}
      </Layer>
      <Layer size={ARC}>
        {even === null ? null : (
          <>
            <path d={markOnArc(at(even))} className="stroke-(length:--spacing) stroke-card" />
            <path d={markOnArc(at(even))} className={EVEN_LINE} />
          </>
        )}
        <path d={markOnArc(at(goal))} className="stroke-(length:--spacing) stroke-card" />
        <path d={markOnArc(at(goal))} className={GOAL_MARK} />
      </Layer>
      <div className="absolute inset-x-0 bottom-0 text-center">
        <Figure text={whole ? amount : percent} size={FIGURE_OF_PIECE} count={count} wholeUnit />
        {chosen.showValue ? (
          <span className="numeric block text-caption text-muted-foreground">
            {say.shared("goalOf", {
              percent: whole ? percent : amount,
              goal: say.amount(reading.of.goal),
            })}
          </span>
        ) : null}
      </div>
    </div>
  );
}

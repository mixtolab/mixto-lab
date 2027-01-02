/** How each thing of the way is said: its names, its figures and what goes beside each cause. */
import { type ListWriter, listWriter } from "@mixto/widgets-kit/even";
import type { Writers } from "@mixto/widgets-kit/numbers";
import type { Tells } from "@mixto/widgets-kit/parts/columns";
import { dateNames } from "@mixto/widgets-kit/parts/dates";
import { changeOf, type Reading } from "@mixto/widgets-kit/parts/reading";
import type { Compared, Sayer, Written } from "@mixto/widgets-kit/parts/say";
import type { FigureTone } from "@mixto/widgets-kit/plot-columns";
import type { BridgeColumn, BridgeOptions } from "./options";
import type { Inside, Path, Step } from "./path";

/** Writes what only the bridge says (`widgets.bridge`). */
export type BridgeTranslate = (
  key:
    | "label"
    | "labelSteps"
    | "up"
    | "down"
    | "adds"
    | "takes"
    | "more"
    | "change"
    | "step"
    | "goes"
    | "ofUp"
    | "ofDown"
    | "ofAdds"
    | "ofTakes"
    | "ofSide"
    | "notAdded"
    | "noBefore"
    | "nothing",
  values?: Readonly<Record<string, string | number>>,
) => string;

/** What goes in a line: a step, or one of the things that are inside it. */
export type Line = Step | Inside;
export const isStep = (line: Line): line is Step => "kind" in line;

export interface BridgeSayer extends Tells<BridgeColumn, Line> {
  readonly t: BridgeTranslate;
  readonly of: Sayer;
  readonly name: (line: Line) => string;
  /** How much it adds or takes, always with its sign. */
  readonly moved: (delta: number) => string;
  /** How much a step is now, beside what was before. */
  readonly now: (line: Line) => string;
  /**
   * Both, with no decimals in what is shortened: «+270 k» for «+269.5 k». `null` if there are none to
   * leave out, or if something that moved would be read as nothing.
   */
  readonly round: Pick<BridgeSayer, "moved" | "now"> | null;
  /** How much there is at a point of the way. */
  readonly level: (value: unknown) => string;
  /** The marks of a scale, all of them written the same way. */
  readonly marks: (marks: readonly number[]) => (mark: number) => string;
  readonly up: string;
  readonly down: string;
  readonly start: string;
  readonly end: string;
  /** What share of everything that goes the same way it is. */
  readonly part: (line: Line) => string;
  /** What the figure of the title says, with how good it is. */
  readonly total: {
    readonly value: number;
    readonly text: (value: unknown) => string;
    readonly percent: string | null;
    readonly tone: FigureTone;
    readonly word: string | null;
  };
}

const NOTHING: Written = { text: "", tone: "quiet", word: null };
const plain = (text: string, tone: FigureTone = "quiet"): Written => ({ text, tone, word: null });

/** The figures of a line, when it has its own. */
export function comparedOf(line: Line): Compared | null {
  if (!isStep(line)) return line.one;
  return line.kind === "subtotal" ? null : line.part;
}

export function bridgeSayer({
  reading,
  path,
  chosen,
  of,
  write,
  t,
}: {
  reading: Reading;
  /** With all its steps. */
  path: Path;
  chosen: BridgeOptions;
  of: Sayer;
  write: Writers;
  t: BridgeTranslate;
}): BridgeSayer {
  const { measure, arrived, category } = reading;
  const dated = dateNames(
    arrived.parts.map(({ name }) => name),
    category,
    write,
  );
  const { compares, steps, start, end, up, down } = path;
  const lines: readonly Line[] = steps.flatMap((step): readonly Line[] => [
    step,
    ...(step.kind === "cause" ? step.inside : []),
  ]);
  const own: ListWriter = listWriter(
    write,
    measure,
    chosen,
    [
      start.raw,
      end.raw,
      ...lines.flatMap((line) => {
        const figures = comparedOf(line);
        return figures ? [figures.now.raw, figures.before.raw] : [line.to];
      }),
    ],
    [up, down, ...lines.map(({ delta }) => delta)],
  );
  /** What is inside a cause goes both ways: its share would be of something that is not there. */
  const part = (line: Line) => {
    const all = line.delta > 0 ? up : down;
    return !isStep(line) || line.kind !== "cause" || line.delta === 0 || all === 0
      ? ""
      : write.share(line.delta / all);
  };
  // Of a step that only adds up, how much it is is what it adds.
  const nowWith = (value: (one: unknown) => string) => (line: Line) => {
    const figures = comparedOf(line);
    return !compares || figures === null || figures.now.value === null
      ? ""
      : value(figures.now.raw);
  };
  const now = nowWith(own.value);
  const cells: Readonly<Record<BridgeColumn, (line: Line) => Written>> = {
    value: (line) => plain(now(line)),
    before: (line) => {
      const figures = comparedOf(line);
      const before = figures?.before.value ?? null;
      return !compares || figures === null || before === null
        ? NOTHING
        : plain(own.value(figures.before.raw));
    },
    percent: (line) => {
      const figures = comparedOf(line);
      // What is gone went down all that it was.
      const isGone = isStep(line) && line.kind === "cause" && line.part.kind === "gone";
      return figures === null || isGone ? NOTHING : plain(of.change(figures).percent ?? "");
    },
    part: (line) => plain(part(line)),
  };
  const heads = (one: string, other: string): Readonly<Record<BridgeColumn, string>> => ({
    value: one,
    before: other,
    percent: "%",
    part: t("ofSide"),
  });
  const [long, short] = [
    heads(of.head("value"), of.head("before")),
    heads(of.brief("value"), of.brief("before")),
  ];
  const change = compares ? of.change(arrived.whole) : null;
  const roundly = () => {
    if (own.form.abbreviate !== "always" || own.form.decimals !== null) return null;
    const form = { ...own.form, decimals: 0 };
    const [value, moved] = [write.value(own.column, form), write.value(own.column, form, true)];
    const none = [moved(0), own.difference(0)];
    const isLost = steps.some(
      ({ delta }) => none.includes(moved(delta)) && !none.includes(own.difference(delta)),
    );
    return isLost ? null : { moved, now: nowWith(value) };
  };
  return {
    t,
    of,
    name: (line) => {
      if (!isStep(line)) return line.one ? of.inner(line.one) : chosen.restName || of.t("others");
      if (line.kind === "subtotal") return line.name;
      if (line.kind === "cause") {
        const { part } = line;
        return dated && part.kind === "part" ? dated(part.name) : of.name(part);
      }
      return chosen.restName === ""
        ? t("more", { count: of.count(line.part.count) })
        : of.name(line.part);
    },
    moved: own.difference,
    now,
    round: roundly(),
    level: own.value,
    marks: (marks) => listWriter(write, own.column, own.form, marks).value,
    up: chosen.upName || t(compares ? "up" : "adds"),
    down: chosen.downName || t(compares ? "down" : "takes"),
    start: of.before,
    end: compares ? of.now : chosen.nowName || of.total,
    part,
    head: (column) => long[column],
    brief: (column) => short[column],
    cell: (column, line) => cells[column](line),
    total: {
      value: compares ? (changeOf(arrived.whole) ?? 0) : (end.value ?? 0),
      text: compares ? own.difference : own.value,
      percent: change?.percent ?? null,
      tone: change?.tone ?? "plain",
      word: change?.word ?? null,
    },
  };
}

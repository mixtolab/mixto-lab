/**
 * What is known before looking at each one (ADR 0413): what goes out, the one that does it the most
 * and whether the two measures go together. The first one rules; the others say what goes with it.
 */
import { FIGURE_OF_PIECE } from "@mixto/widgets-kit/figure";
import type { Finding } from "@mixto/widgets-kit/told";
import { stepsOf } from "./frame";
import type { FactKey, ScatterOptions } from "./options";
import type { Axis, Point, Reading, Usual } from "./read";
import { cornerOf, inSentence, type Sayer } from "./say";

export interface Fact extends Finding {
  /** What choosing it does: tell apart those that go out, or the one it is about. */
  readonly tells: "out" | Point | null;
}

/** Under this, that one goes up when the other does is no more than chance. */
const LEAST_TOGETHER = 0.58;
const LEAST_POINTS = 5;
/** From here it would be ten of every ten, and it is not all of them. */
const ALMOST = 0.95;
/** What is beside it means that there are three different places across, at the least. */
const FEW_PLACES = 3;

function outFact(reading: Reading, loud: readonly Point[], say: Sayer, chosen: ScatterOptions) {
  const { kind, points } = reading;
  const { t } = say;
  const count = say.count(points.length);
  const isStar = kind === "corners" && reading.counts !== null && chosen.star !== "none";
  if (kind === "none" || kind === "few" || (kind === "corners" && !isStar)) {
    const alike = new Set(points.map(({ u }) => u)).size < FEW_PLACES;
    return {
      label: say.many,
      figure: count,
      unit: kind === "few" ? t(alike && points.length >= chosen.least ? "alike" : "tooFew") : "",
      tells: null,
    };
  }
  return {
    label:
      kind === "corners" && chosen.star !== "none" ? cornerOf(t, chosen, chosen.star) : t("out"),
    figure: say.count(loud.length),
    unit: t("of", { count }),
    tells: loud.length > 0 ? ("out" as const) : null,
  };
}

function mostFact({ kind }: Reading, loud: readonly Point[], say: Sayer) {
  const [first] = loud;
  if (!first || kind === "corners") return null;
  const axis = first.by;
  return {
    label: say.t("most"),
    figure: first.name,
    unit:
      first.gap === null
        ? say.t("named", { name: say[axis].title, value: say[axis].of(first) })
        : say.gap(first.gap),
    tells: first,
  };
}

function togetherFact({ ties, points }: Reading, say: Sayer) {
  if (!ties || points.length < LEAST_POINTS) return null;
  const { t, locale } = say;
  const names = { x: inSentence(say.x.title, locale), y: inSentence(say.y.title, locale) };
  if (ties.share < LEAST_TOGETHER) {
    return {
      label: t("both", { x: say.x.title, y: names.y }),
      figure: t("apart"),
      unit: "",
      tells: null,
    };
  }
  return {
    label: t(ties.up ? "goUp" : "goDown", names),
    figure:
      ties.share === 1
        ? t("always")
        : ties.share >= ALMOST
          ? t("almost")
          : t("outOfTen", { count: Math.round(ties.share * 10) }),
    unit: "",
    tells: null,
  };
}

function slopeFact(usual: readonly Usual[], say: Sayer, chosen: ScatterOptions) {
  const all = usual.find(({ group }) => group === null);
  if (!all?.follow || chosen.yScale === "times") return null;
  const name = inSentence(say.x.title, say.locale);
  const { slope } = all.follow;
  if (chosen.xScale === "times") {
    return {
      label: say.t("twice", { name }),
      figure: say.gap(slope * Math.log10(2)),
      unit: "",
      tells: null,
    };
  }
  // By a round amount that is a part of the way they go.
  const steps = stepsOf(0, all.to - all.from, 5, "even");
  const step = steps[1]?.value ?? 0;
  if (step === 0) return null;
  return {
    label: say.t("byEach", { value: say.x.value(step), name }),
    figure: say.gap(slope * step),
    unit: "",
    tells: null,
  };
}

/** What was chosen to be said, in its order. One there is no figure for is not said. */
export function factsOf(
  reading: Reading,
  loud: readonly Point[],
  say: Sayer,
  chosen: ScatterOptions,
): readonly Fact[] {
  const { t } = say;
  const { points, typical, usual } = reading;
  const found = (key: FactKey): Fact | null => {
    switch (key) {
      case "out":
        return outFact(reading, loud, say, chosen);
      case "most":
        return mostFact(reading, loud, say);
      case "together":
        return togetherFact(reading, say);
      case "slope":
        return slopeFact(usual, say, chosen);
      case "typical":
        return {
          label: t("median"),
          figure: t("both", { x: say.x.value(typical.x), y: say.y.value(typical.y) }),
          unit: "",
          tells: null,
        };
      case "count":
        return { label: say.many, figure: say.count(points.length), unit: "", tells: null };
    }
  };
  return chosen.facts.flatMap(({ says, name, detail }) => {
    const fact = found(says);
    if (!fact) return [];
    return [{ ...fact, label: name.trim() || fact.label, unit: detail ? fact.unit : "" }];
  });
}

/** The same of a single one: each measure with the middle one and its place, and how far it is. */
export function factsOfOne(
  reading: Reading,
  point: Point,
  say: Sayer,
  chosen: ScatterOptions,
): readonly Fact[] {
  const { t } = say;
  const alone = reading.points.length < 2;
  const of = (axis: Axis): Fact => ({
    label: say[axis].title,
    figure: say[axis].of(point),
    unit: alone
      ? ""
      : [
          chosen.showUsual ? t("middle", { value: say[axis].value(reading.typical[axis]) }) : null,
          chosen.showPlace ? t("ordinal", { place: point.rank[axis] }) : null,
        ]
          .filter((text) => text !== null)
          .join(" · "),
    tells: null,
  });
  return [
    {
      label: reading.groups[point.group]?.name ?? say.each,
      figure: point.name,
      unit: "",
      tells: alone ? null : point,
    },
    of("x"),
    of("y"),
    ...(point.gap === null || point.expected === null
      ? []
      : [
          {
            label: t("difference"),
            figure: say.gap(point.gap),
            unit: chosen.showExpected
              ? t("wasExpected", { value: say.expected(point.expected) })
              : "",
            tells: null,
          },
        ]),
  ];
}

/** The figure that rules: there is only one in the piece. */
const LEAD = `numeric min-w-0 truncate ${FIGURE_OF_PIECE} font-figure text-foreground`;
/** One that goes with it may be a name, which is read whole. */
const BESIDE =
  "numeric line-clamp-2 min-w-0 break-words text-body-large font-figure text-foreground";

/** What a figure is of may be a whole sentence, which goes in two lines if it does not fit in one. */
function Said({
  said,
  leads,
  marked,
  onMark,
  hint,
}: {
  said: Fact;
  leads: boolean;
  marked: boolean;
  onMark: (() => void) | null;
  hint: string;
}) {
  const inside = (
    <>
      <span className="line-clamp-2 text-caption text-muted-foreground">{said.label}</span>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span className={leads ? LEAD : BESIDE}>{said.figure}</span>
        {said.unit === "" ? null : (
          <span className={`numeric text-muted-foreground ${leads ? "text-body" : "text-caption"}`}>
            {said.unit}
          </span>
        )}
      </span>
    </>
  );
  if (!onMark) return <div className="min-w-0">{inside}</div>;
  return (
    <button
      type="button"
      aria-pressed={marked}
      title={hint}
      onClick={onMark}
      className="-mx-2 -my-1 min-w-0 cursor-pointer rounded-theme border-0 bg-transparent px-2 py-1 text-left hover:bg-muted aria-pressed:bg-primary/10"
    >
      {inside}
    </button>
  );
}

export function Facts({
  facts,
  hint,
  isMarked,
  onMark,
}: {
  facts: readonly Fact[];
  hint: string;
  isMarked: (tells: NonNullable<Fact["tells"]>) => boolean;
  onMark: (tells: NonNullable<Fact["tells"]>) => void;
}) {
  return facts.map((fact, at) => {
    const { tells } = fact;
    return (
      // Its place is its identity: the same one may be said twice, with another name.
      // biome-ignore lint/suspicious/noArrayIndexKey: see above
      <div key={at} data-scatter-fact="" className="min-w-0 max-w-full">
        <Said
          said={fact}
          leads={at === 0}
          marked={tells !== null && isMarked(tells)}
          onMark={tells === null ? null : () => onMark(tells)}
          hint={hint}
        />
      </div>
    );
  });
}

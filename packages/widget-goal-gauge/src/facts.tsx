/** What is said of a goal in large, and the names of what is drawn (ADR 0367). */
import { type Finding, Told } from "@mixto/widgets-kit/told";
import type { ReactNode } from "react";
import type { GoalOptions } from "./options";
import { neededIn } from "./pace";
import type { Reading } from "./read";
import { type Hue, Sample, type SampleKind } from "./samples";
import type { Sayer } from "./say";

type Known = Exclude<Reading, { kind: "none" }>;

/** The figure, how much of its goal it is and until when it goes. */
function leadOf(reading: Known, say: Sayer, chosen: GoalOptions): Finding {
  const { t, f, shared, what } = say;
  const { done, goal, share } = reading.of;
  const now = reading.kind === "single" ? undefined : reading.dates.days[reading.of.passed - 1];
  const when =
    now === undefined || reading.kind === "single" ? null : say.date(now, reading.dates.step);
  const label =
    when === null
      ? what
      : reading.kind === "run"
        ? t("until", { name: what, date: when })
        : f("headline", { name: what, when });
  if (reading.kind === "level") {
    return { label, figure: say.amount(done), unit: say.goalInside(goal) };
  }
  return chosen.lead === "value"
    ? {
        label,
        figure: say.amount(done),
        unit: shared("goalOf", { percent: say.share(share), goal: say.amount(goal) }),
      }
    : {
        label,
        figure: say.share(share),
        unit: shared("goalOf", { percent: say.amount(done), goal: say.amount(goal) }),
      };
}

/** How far the goal is, and what each date still to come has to bring. */
function gapOf(reading: Known, say: Sayer, chosen: GoalOptions): Finding | null {
  const { t } = say;
  const { target } = chosen;
  const { missing } = reading.of;
  if (say.tidy(missing) === 0) return null;
  const figure = say.distance(missing);
  if (missing < 0) return { label: t("over", { target }), figure, unit: "" };
  if (reading.kind === "level" && target === "limit") {
    return {
      label: chosen.goalName ? t("underNamed", { goal: chosen.goalName }) : t("under"),
      figure,
      unit: "",
    };
  }
  const label = t("missing", { target });
  if (reading.kind !== "run" || reading.of.passed === reading.of.count) {
    return { label, figure, unit: "" };
  }
  const { count, passed } = reading.of;
  const each = neededIn(reading.of, passed, count - 1) / (count - passed);
  return { label, figure, unit: t("per", { amount: say.rate(each), step: reading.dates.step }) };
}

export interface Facts {
  readonly lead: Finding;
  readonly gap: Finding | null;
  readonly close: Finding | null;
  readonly hits: Finding | null;
}

export function factsOf(
  reading: Known,
  say: Sayer,
  chosen: GoalOptions,
  /** The samples of what is missing and of the pace, when what they say is all that names them. */
  samples: { readonly gap: ReactNode; readonly close: ReactNode } | null,
): Facts {
  const { t } = say;
  const estimate = reading.kind === "run" ? reading.of.estimate : null;
  const off = estimate ? estimate.close - reading.of.goal : 0;
  const gap = gapOf(reading, say, chosen);
  return {
    lead: leadOf(reading, say, chosen),
    gap: gap && { ...gap, swatch: samples?.gap },
    close: estimate && {
      label: t(samples ? "closesShort" : "closes"),
      figure: say.amount(estimate.close),
      unit: say.tidy(off) === 0 ? "" : say.gap(off),
      tone: say.tone(off),
      swatch: samples?.close,
    },
    hits:
      reading.kind === "level" && reading.of.looked > 1
        ? {
            label: t("hits", { target: chosen.target }),
            figure: t("some", {
              some: String(reading.of.reached),
              all: String(reading.of.looked),
            }),
            unit: t("steps", { step: reading.dates.step }),
          }
        : null,
  };
}

/** How much larger a figure, and what goes beside it, are than the letter they are measured with. */
const LARGE = 2.5;
const BESIDE = 1.2;
const BETWEEN = 48;

/** How wide the facts are one beside another, all of them as large. */
export function widthOfFacts(
  { lead, gap, close, hits }: Omit<Facts, "lead"> & { readonly lead: Finding | null },
  widthOf: (text: string) => number,
): number {
  const known = [lead, gap, close, hits].filter((one) => one !== null);
  const wide = known.map(({ label, figure, unit }) =>
    Math.max(widthOf(label), widthOf(figure) * LARGE + widthOf(unit) * BESIDE),
  );
  return wide.reduce((all, one) => all + one + BETWEEN, -BETWEEN);
}

/** The large figure and, beside it or under it, what else is known. */
export function Summary({
  facts,
  first = true,
  rest = true,
  marked,
  onMark,
  hint,
  small,
  split = false,
}: {
  facts: Facts;
  /** `false`: the main figure, or what goes with it, is said in another place. */
  first?: boolean;
  rest?: boolean;
  marked: boolean;
  /** `null`: the dates that met the goal are not drawn. */
  onMark: (() => void) | null;
  hint: string;
  /** What is not the main figure goes smaller, on a line of its own. */
  small: boolean;
  /** In two halves, each one with what goes beside it under it. */
  split?: boolean;
}) {
  const { lead, ...others } = facts;
  const said = (key: "gap" | "close" | "hits") => {
    const one = others[key];
    if (one === null) return null;
    return (
      <Told
        key={key}
        said={one}
        small={small}
        marked={key === "hits" && marked}
        onMark={key === "hits" ? onMark : null}
        hint={hint}
      />
    );
  };
  return (
    <div
      className={`min-w-0 items-start gap-y-2 ${split ? "grid grid-cols-2 gap-x-4" : "flex flex-wrap gap-x-6 md:gap-x-10"}`}
    >
      {first ? (
        <div className={`min-w-0 ${split ? "col-span-2" : small ? "basis-full" : ""}`}>
          <Told said={lead} marked={false} onMark={null} hint="" />
        </div>
      ) : null}
      {rest ? (
        <>
          {said("gap")}
          {said("close")}
          {said("hits")}
        </>
      ) : null}
    </div>
  );
}

export interface Named {
  readonly key: string;
  readonly kind: SampleKind;
  readonly name: string;
  readonly figure?: string | undefined;
}

/** What each thing drawn is called. */
export function Names({
  names,
  hue,
  chosen,
  className = "flex-wrap gap-x-4 gap-y-1",
}: {
  names: readonly Named[];
  hue: Hue;
  chosen: GoalOptions;
  className?: string;
}): ReactNode {
  return (
    <ul
      className={`m-0 flex min-w-0 list-none p-0 text-caption text-muted-foreground ${className}`}
    >
      {names.map(({ key, kind, name, figure }) => (
        <li key={key} className="flex items-center gap-2 whitespace-nowrap">
          <Sample kind={kind} hue={hue} chosen={chosen} />
          <span>{name}</span>
          {figure === undefined ? null : (
            <span className="numeric -ml-1 font-emphasis text-foreground">{figure}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

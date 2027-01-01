/** What is said of a figure in its range in large, before looking at its drawing (ADR 0376). */
import { type Finding, Told } from "@mixto/widgets-kit/told";
import type { ReactNode } from "react";
import type { BulletOptions } from "./options";
import { alarmTone, ZoneTag } from "./paint";
import { farnessOf, type Listed, streakOf } from "./read";
import type { Known, Sayer } from "./say";

export interface Fact extends Finding {
  readonly key: "now" | "back" | "out" | "far";
}

export function factsOf(
  reading: Known,
  say: Sayer,
  chosen: BulletOptions,
  asked: {
    readonly nameOf: (row: Listed) => string;
    readonly headline: (name: string, when: string) => string;
    /** The dates that were out of their range can be told apart in the drawing. */
    readonly dated: boolean;
  },
): readonly Fact[] {
  const { t } = say;
  const named = (what: string, when: unknown, step: Parameters<Sayer["date"]>[1]) =>
    when === null || when === undefined ? what : asked.headline(what, say.date(when, step));
  if (reading.kind === "names") {
    const known = reading.rows.filter(({ judged }) => judged?.known);
    const out = known.filter(({ judged }) => judged?.off);
    if (known.length === 0) return [];
    const [first, ...others] = out;
    const far = first && others.reduce((a, b) => (farnessOf(b) > farnessOf(a) ? b : a), first);
    return [
      {
        key: "out",
        label: named(
          t("outside", { ...say.home }),
          reading.when,
          reading.axis?.type === "date" ? "day" : null,
        ),
        figure: t("some", { some: say.count(out.length), all: say.count(known.length) }),
        unit: "",
      },
      ...(far?.judged
        ? [
            {
              key: "far" as const,
              label: t("farthest", { ...say.home }),
              figure: asked.nameOf(far),
              unit: say.tidy(far.judged.out) === 0 ? t("edge") : say.gap(far.judged.out),
              tone: alarmTone(chosen),
            },
          ]
        : []),
    ];
  }
  const place = reading.kind === "one" ? reading.place : reading.places[reading.now];
  const { value = null, judged = null } = place ?? {};
  if (value === null) return [];
  const step = reading.kind === "dates" ? reading.step : "day";
  const now: Fact = {
    key: "now",
    label: named(
      say.what,
      reading.kind === "one" ? reading.when : reading.keys[reading.now],
      reading.axis?.type === "date" ? step : null,
    ),
    figure: say.amount(value),
    unit: "",
    tag: judged ? <ZoneTag zone={judged.zone} chosen={chosen} /> : null,
  };
  if (!judged?.known) return [now];
  const places = reading.kind === "dates" ? reading.places : [];
  const time =
    reading.kind === "dates" ? t("time", { step: reading.lasts, count: streakOf(places) }) : null;
  const back = say.back(judged);
  const known = places.filter((one) => one.judged);
  const out = known.filter((one) => one.judged?.off);
  return [
    now,
    ...(judged.off
      ? chosen.showBack && back !== null
        ? [
            {
              key: "back" as const,
              label: t("back", { ...say.spoken(judged.home) }),
              figure: back,
              unit: time === null ? "" : t("since", { time }),
            },
          ]
        : []
      : time === null
        ? []
        : [
            {
              key: "back" as const,
              label: t("inside", { ...say.spoken(judged.home) }),
              figure: time,
              unit: t("straight"),
            },
          ]),
    ...(asked.dated && reading.kind === "dates"
      ? [
          {
            key: "out" as const,
            label: t("outside", { ...say.home }),
            figure: t("some", { some: say.count(out.length), all: say.count(known.length) }),
            unit: t("steps", { step: reading.lasts }),
          },
        ]
      : []),
  ];
}

/** The large figure and, beside it or under it, what else is known. */
export function Summary({
  facts,
  small,
  marked,
  onMark,
  hint,
}: {
  facts: readonly Fact[];
  /** There is only room for the first one as large: the others go under it, in two halves. */
  small: boolean;
  marked: boolean;
  /** `null`: what is out of its range is not told apart in the drawing. */
  onMark: (() => void) | null;
  hint: string;
}): ReactNode {
  return (
    <div
      className={`min-w-0 items-start gap-y-2 ${small ? "grid grid-cols-2 gap-x-4" : "flex flex-wrap gap-x-10"}`}
    >
      {facts.map((fact, at) => (
        <div
          key={fact.key}
          className={`min-w-0 ${small && (at === 0 || facts.length === 2) ? "col-span-2" : ""}`}
        >
          <Told
            said={fact}
            small={small && at > 0}
            marked={fact.key === "out" && marked}
            onMark={fact.key === "out" ? onMark : null}
            hint={hint}
          />
        </div>
      ))}
    </div>
  );
}

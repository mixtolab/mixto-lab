/**
 * What sums up a chart (ADR 0336 and 0339): the figure over it, with what it is compared with, and
 * those of the measures that are looked at one at a time.
 */

import type { ReactNode } from "react";
import type { GoodWhen, ValueForm } from "./choices";
import { countUp } from "./entrance";
import { FIGURE_OF_PIECE, Figure } from "./figure";
import {
  amountOf,
  type Contrast,
  type FigureTranslate,
  type Measure,
  type SharedTranslate,
  type Summary,
} from "./figures";
import { oneForm, type Writers } from "./numbers";
import { type FigureTone, toneOf } from "./plot-columns";

/** A measure summed up, already written. */
export interface SaidSummary {
  readonly name: string;
  /** What it is of: some dates, one of them or all of it. */
  readonly when: string;
  /** Its figure is one of its values, and not all of them together. */
  readonly single: boolean;
  readonly value: unknown;
  readonly text: (value: unknown) => string;
  readonly base: { readonly text: string; readonly name: string; readonly swatch: string } | null;
  readonly amount: string | null;
  readonly change: string | null;
  readonly tone: FigureTone;
  readonly partial: boolean;
}

/** Writes what sums up a measure: its figure, what it is compared with and the change. */
export function saySummary({
  name,
  when,
  own,
  contrast,
  summary,
  swatch,
  form,
  changeDecimals,
  goodWhen,
  write,
  shared,
}: {
  name: string;
  when: string;
  own: Measure;
  contrast: Contrast | null;
  summary: Summary;
  /** The sample of what it is compared with, as it is drawn. */
  swatch: string;
  form: ValueForm;
  /** Those of the percentages; `null`, as many as this place takes. */
  changeDecimals: number | null;
  goodWhen: GoodWhen;
  write: Writers;
  shared: SharedTranslate;
}): SaidSummary {
  const { pair } = summary;
  // The figure and what it differs by are written the same way: both abbreviated, or neither.
  const one = oneForm(form, [summary.value, pair?.base]);
  const text = write.value(own.column, one);
  const change = pair
    ? write.change(
        own.column,
        form,
        pair.value,
        pair.base,
        contrast?.column,
        changeDecimals ?? undefined,
      )
    : null;
  const amount = pair ? amountOf(pair.value, pair.base) : null;
  return {
    name,
    when,
    single: summary.row !== null,
    value: summary.value,
    text,
    base: pair && contrast ? { text: text(pair.base), name: contrast.name, swatch } : null,
    // Between two percentages the difference already is in points.
    amount: amount === null || change?.points ? null : write.value(own.column, one, true)(amount),
    change:
      change === null || change.change === null
        ? null
        : change.points
          ? shared("points", { value: change.text })
          : change.text,
    tone: toneOf(change?.change ?? null, goodWhen),
    partial: summary.partial,
  };
}

const CHIP: Readonly<Record<FigureTone, string>> = {
  up: "bg-trend-up/10 text-trend-up",
  down: "bg-trend-down/10 text-trend-down",
  quiet: "bg-muted text-foreground",
  plain: "bg-muted text-foreground",
};
const CHANGE: Readonly<Record<FigureTone, string>> = {
  up: "text-trend-up",
  down: "text-trend-down",
  quiet: "text-muted-foreground",
  plain: "text-muted-foreground",
};

/** Whether a change is good or bad is not said by its color alone. */
function Word({ tone, shared }: { tone: FigureTone; shared: SharedTranslate }) {
  if (tone !== "up" && tone !== "down") return null;
  return <span className="sr-only"> {shared(tone === "up" ? "tone.good" : "tone.bad")}</span>;
}

const HeadlineName = ({ name, cut }: { name: string; cut: boolean }) =>
  cut ? <span className="truncate">{name}</span> : name;

export function Headline({
  summary,
  swatch,
  t,
  shared,
  children,
}: {
  summary: SaidSummary;
  /** The sample of what it is of, as it is drawn, when more than one thing is. */
  swatch?: string | undefined;
  t: FigureTranslate;
  shared: SharedTranslate;
  /** What can be done with what it says, at its end. */
  children?: ReactNode;
}) {
  const { name, when, value, text, base, amount, change, tone } = summary;
  const changed = [amount, change].filter((one) => one !== null).join(" · ");
  return (
    <div className="flex min-w-0 flex-col">
      <p
        className={`m-0 min-w-0 truncate text-caption text-muted-foreground ${swatch === undefined ? "" : "flex items-center gap-1.5"}`}
      >
        {swatch === undefined ? null : <span aria-hidden="true" className={swatch} />}
        <HeadlineName name={when === "" ? name : t("headline", { name, when })} cut={!!swatch} />
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <Figure text={text(value)} size={FIGURE_OF_PIECE} count={countUp(value, text)} wholeUnit />
        {base ? (
          <span className="numeric flex min-w-0 items-center gap-2 text-body text-muted-foreground">
            <span aria-hidden="true" className={base.swatch} />
            {base.text} {base.name}
          </span>
        ) : null}
        {changed === "" ? null : (
          <span
            className={`numeric rounded-theme-small px-2 py-0.5 text-body font-emphasis ${CHIP[tone]}`}
          >
            {changed}
            <Word tone={tone} shared={shared} />
          </span>
        )}
        {children}
      </div>
    </div>
  );
}

export function MeasurePicker({
  label,
  picks,
  chosen,
  onChoose,
  t,
  shared,
}: {
  label: string;
  t: FigureTranslate;
  shared: SharedTranslate;
  picks: readonly {
    readonly key: string;
    readonly name: string;
    readonly summary: SaidSummary | null;
  }[];
  chosen: number;
  onChoose: (place: number) => void;
}) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-wrap gap-(--mx-border-thin) overflow-hidden rounded-b-theme-large border-0 border-t-(length:--mx-border-thin) border-solid border-border bg-border p-0">
      <legend className="sr-only">{label}</legend>
      {picks.map(({ key, name, summary }, place) => (
        <div key={key} className="flex min-w-36 flex-1 bg-card">
          <button
            type="button"
            aria-pressed={place === chosen}
            onClick={() => onChoose(place)}
            className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 px-card py-3 text-left hover:bg-muted aria-pressed:bg-primary/10"
          >
            <span className="w-full truncate text-caption text-muted-foreground">
              {/* A total is of everything that is seen; a single value says which one it is. */}
              {summary?.single ? t("headline", { name, when: summary.when }) : name}
            </span>
            {summary ? (
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="numeric text-display-small font-figure text-foreground">
                  {summary.text(summary.value)}
                </span>
                {summary.change === null ? null : (
                  <span className={`numeric text-caption font-emphasis ${CHANGE[summary.tone]}`}>
                    {summary.change}
                    <Word tone={summary.tone} shared={shared} />
                  </span>
                )}
              </span>
            ) : null}
          </button>
        </div>
      ))}
    </fieldset>
  );
}

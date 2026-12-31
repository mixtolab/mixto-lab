/**
 * What sums up the lines (ADR 0335): the figure over them, with what it is compared with, and those
 * of the lines that are looked at one at a time.
 */
import { countUp } from "@mixto/widgets-kit/entrance";
import { Figure } from "@mixto/widgets-kit/figure";
import type { FigureTone } from "@mixto/widgets-kit/plot-columns";
import { useTranslations } from "next-intl";

/** A line summed up, already written. */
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
function Word({ tone }: { tone: FigureTone }) {
  const shared = useTranslations("widgets.shared");
  if (tone !== "up" && tone !== "down") return null;
  return <span className="sr-only"> {shared(tone === "up" ? "tone.good" : "tone.bad")}</span>;
}

export function Headline({ summary }: { summary: SaidSummary }) {
  const t = useTranslations("widgets.lineChart");
  const { name, when, value, text, base, amount, change, tone } = summary;
  const changed = [amount, change].filter((one) => one !== null).join(" · ");
  return (
    <div className="flex min-w-0 flex-col">
      <p className="m-0 min-w-0 truncate text-caption text-muted-foreground">
        {t("headline", { name, when })}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <Figure text={text(value)} count={countUp(value, text)} wholeUnit />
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
            <Word tone={tone} />
          </span>
        )}
      </div>
    </div>
  );
}

export function MeasurePicker({
  label,
  picks,
  chosen,
  onChoose,
}: {
  label: string;
  picks: readonly {
    readonly key: string;
    readonly name: string;
    readonly summary: SaidSummary | null;
  }[];
  chosen: number;
  onChoose: (place: number) => void;
}) {
  const t = useTranslations("widgets.lineChart");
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
                <span className="numeric text-subtitle font-figure text-foreground">
                  {summary.text(summary.value)}
                </span>
                {summary.change === null ? null : (
                  <span className={`numeric text-caption font-emphasis ${CHANGE[summary.tone]}`}>
                    {summary.change}
                    <Word tone={summary.tone} />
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

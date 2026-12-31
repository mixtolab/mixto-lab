/** What is said of a column when it is pointed at (ADR 0335). */

import type { Differences, GoodWhen, ValueForm } from "./choices";
import {
  amountOf,
  type Contrast,
  type FigureTranslate,
  rankOf,
  type SharedTranslate,
  type ShownLine,
} from "./figures";
import type { Writers } from "./numbers";
import { oneForm, toNumber } from "./numbers";
import { type CardLine, PlotCard, toneOf } from "./plot-columns";

export function Pointed({
  row,
  title,
  lines,
  contrast,
  chosen,
  write,
  t,
  shared,
  note,
  block,
}: {
  row: number;
  /** The name of the column, whole. */
  title: string;
  lines: readonly ShownLine[];
  /** What the only one there is goes against. */
  contrast: Contrast | null;
  chosen: {
    readonly form: ValueForm;
    readonly differences: Differences;
    readonly goodWhen: GoodWhen;
  };
  write: Writers;
  t: FigureTranslate;
  shared: SharedTranslate;
  /** What is said at the end; without it, its place among all. */
  note?: string | null | undefined;
  /** Its values are areas and not strokes: the same as their swatches. */
  block?: boolean | undefined;
}) {
  const { differences, goodWhen } = chosen;
  // A figure and what it differs by are written the same way: both abbreviated, or neither.
  const form = oneForm(
    chosen.form,
    [...lines, ...(contrast ? [contrast] : [])].map(({ values }) => values[row]),
  );
  const said = lines.map((line): CardLine => {
    const value = line.values[row];
    const projected = line.projected?.[row];
    const goesOn = toNumber(value) === null && toNumber(projected) !== null;
    const now = contrast?.position === null ? t("now") : line.name;
    return {
      key: line.key,
      name: goesOn && lines.length === 1 ? t("projection") : now,
      text: write.value(line.column, form)(goesOn ? projected : value),
      swatch: line.swatch ?? "bg-chart-1",
      block,
      strong: !goesOn,
    };
  });
  const [line] = lines;
  const base = contrast?.values[row];
  if (contrast) {
    said.push({
      key: contrast.key,
      name: contrast.lead,
      text: write.value(contrast.column, form)(base),
      swatch: "bg-chart-guide",
    });
  }
  const change =
    line && contrast
      ? write.change(line.column, form, line.values[row], base, contrast.column)
      : null;
  const amount = line && contrast ? amountOf(line.values[row], base) : null;
  const written = [
    // Between two percentages the difference already is in points.
    amount === null || change?.points ? null : write.value(line?.column, form, true)(amount),
    change === null || change.change === null
      ? null
      : change.points
        ? shared("points", { value: change.text })
        : change.text,
  ].filter((text) => text !== null);
  const rank = line && lines.length === 1 ? rankOf(line.values, row) : null;
  return (
    <PlotCard
      title={title}
      lines={said}
      outcome={
        written.length === 0 || differences === "none"
          ? null
          : {
              key: "difference",
              name: t("difference"),
              text: written.join(" · "),
              strong: true,
              tone: toneAloud(toneOf(change?.change ?? null, goodWhen)),
            }
      }
      note={note === undefined ? rank && t("rank", { ...rank }) : note}
    />
  );
}

/** Without good or bad, the difference is still the figure that is read. */
const toneAloud = (tone: ReturnType<typeof toneOf>) => (tone === "quiet" ? "plain" : tone);

/** What is said of a column when it is pointed at (ADR 0335). */
import type { Writers } from "@mixto/widgets-kit/numbers";
import { oneForm, toNumber } from "@mixto/widgets-kit/numbers";
import { type CardLine, PlotCard, toneOf } from "@mixto/widgets-kit/plot-columns";
import { useTranslations } from "next-intl";
import { amountOf, type Contrast, rankOf, type ShownLine } from "./figures";
import type { LineOptions } from "./options";

export function Pointed({
  row,
  title,
  lines,
  contrast,
  swatches,
  chosen,
  write,
}: {
  row: number;
  /** The name of the column, whole. */
  title: string;
  lines: readonly ShownLine[];
  /** What the only line there is goes against. */
  contrast: Contrast | null;
  /** The strokes of the only line and of what it goes against. */
  swatches: { readonly own: string; readonly against: string };
  chosen: LineOptions;
  write: Writers;
}) {
  const t = useTranslations("widgets.lineChart");
  const shared = useTranslations("widgets.shared");
  const { differences, goodWhen, words, changeDecimals } = chosen;
  // A figure and what it differs by are written the same way: both abbreviated, or neither.
  const form = oneForm(
    chosen.form,
    [...lines, ...(contrast ? [contrast] : [])].map(({ values }) => values[row]),
  );
  const said = lines.map((line): CardLine => {
    const value = line.values[row];
    const projected = line.projected?.[row];
    const goesOn = toNumber(value) === null && toNumber(projected) !== null;
    const now = contrast?.position === null ? words.current || t("now") : line.name;
    return {
      key: line.key,
      name: goesOn && lines.length === 1 ? t("projection") : now,
      text: write.value(line.column, form)(goesOn ? projected : value),
      swatch: line.swatch ?? swatches.own,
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
      swatch: swatches.against,
    });
  }
  const change =
    line && contrast
      ? write.change(
          line.column,
          form,
          line.values[row],
          base,
          contrast.column,
          changeDecimals ?? undefined,
        )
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
  const rank = chosen.showRank && line && lines.length === 1 ? rankOf(line.values, row) : null;
  return (
    <PlotCard
      title={title}
      lines={said}
      outcome={
        written.length === 0 || differences === "none"
          ? null
          : {
              key: "difference",
              name: words.difference || t("difference"),
              text: written.join(" · "),
              strong: true,
              tone: toneAloud(toneOf(change?.change ?? null, goodWhen)),
            }
      }
      note={rank && t("rank", { ...rank })}
    />
  );
}

/** Without good or bad, the difference is still the figure that is read. */
const toneAloud = (tone: ReturnType<typeof toneOf>) => (tone === "quiet" ? "plain" : tone);

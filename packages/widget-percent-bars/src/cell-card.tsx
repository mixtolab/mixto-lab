/** What is said of a part in a bar when it is pointed at. */
import type { Sayer } from "@mixto/widgets-kit/parts/say";
import { type CardLine, PlotCard } from "@mixto/widgets-kit/plot-columns";
import type { Bar, Cell } from "./crossing";
import type { PercentBarsOptions } from "./options";
import type { BarsSayer } from "./say-several";

export interface CardWords {
  /** «Of {bar}». */
  readonly ofBar: string;
  /** What the share of the part in everything is called. */
  readonly ofAll: string;
}

export function CellCard({
  bar,
  cell,
  part,
  whole,
  say,
  says,
  chosen,
  words,
}: {
  bar: Bar;
  cell: Cell;
  /** What the part is called. */
  part: string;
  /** The same part in everything. */
  whole: Cell | undefined;
  say: Sayer;
  says: BarsSayer;
  chosen: PercentBarsOptions;
  words: CardWords;
}) {
  const { t } = say;
  const { amount, percent, tone } = say.change(cell);
  const moved = says.points(cell.share, cell.was);
  const lines: CardLine[] = [];
  const add = (key: string, name: string, text: string, more: Partial<CardLine> = {}) => {
    if (text !== "") lines.push({ key, name, text, ...more });
  };
  if (chosen.cardShare) {
    add("share", words.ofBar, says.share(cell), { strong: true, moved: moved.text || undefined });
    if (bar.kind !== "whole") add("all", words.ofAll, says.share(whole));
  }
  if (cell.now.value !== null)
    add("now", say.now, say.value(cell.now), { strong: !chosen.cardShare });
  if (chosen.cardBefore && cell.before.value !== null) {
    add("before", say.before, say.value(cell.before));
  }
  if (chosen.cardChange && amount !== null) {
    const move = amount.startsWith("-") || amount.startsWith("−") ? "fell" : "rose";
    const bare = (text: string) => text.replace(/^[+\-−]\s?/, "");
    const text =
      percent === null ? bare(amount) : t("both", { amount: bare(amount), percent: bare(percent) });
    const same = (cell.now.value ?? 0) === (cell.before.value ?? 0);
    add("change", t(same ? "same" : move), text, { tone });
  }
  return (
    <PlotCard
      title={t("inPart", { name: says.name(bar), part })}
      lines={lines}
      outcome={null}
      note={null}
    />
  );
}

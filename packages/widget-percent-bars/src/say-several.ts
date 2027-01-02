/** How each bar is said when they are several: its name, its figures and what stands out of them. */
import type { WidgetColumn } from "@mixto/widgets";
import { DEFAULT_FORM, type GoodWhen } from "@mixto/widgets-kit/choices";
import { type DateStep, evenDates, isDay, lastDayOf } from "@mixto/widgets-kit/date-steps";
import type { Writers } from "@mixto/widgets-kit/numbers";
import type { Tells } from "@mixto/widgets-kit/parts/columns";
import type { Fact } from "@mixto/widgets-kit/parts/facts";
import type { Sayer, Written } from "@mixto/widgets-kit/parts/say";
import { type FigureTone, toneOf } from "@mixto/widgets-kit/plot-columns";
import { type Bar, type Cell, type Crossing, cellOf } from "./crossing";
import type { FigureKey, PercentBarsOptions } from "./options";

/** A share is said with points between two of them, as any other percentage. */
const SHARE: WidgetColumn = { name: "", type: "decimal", role: "measure", format: "percent" };
const ROUND: WidgetColumn = { ...SHARE, decimals: 0 };

/** A bar with the part it is compared by. */
export interface Told {
  readonly bar: Bar;
  readonly cell: Cell | undefined;
}

export interface BarsSayer extends Tells<FigureKey, Told> {
  readonly name: (bar: Bar) => string;
  readonly share: (cell: Cell | undefined) => string;
  /** The same without decimals, for where there is no room for them. */
  readonly round: (cell: Cell | undefined) => string;
  /** How far a share is from another one. */
  readonly points: (share: number | null, from: number | null) => Written;
  /** The share of the subject in everything. */
  readonly whole: number | null;
}

const PLAIN: Written = { text: "", tone: "quiet", word: null };

/** The names of some dates: each one is a whole period, and its year is said when they are of two. */
function datesOf(bars: readonly Bar[], write: Writers): ((bar: Bar) => string) | null {
  const days = bars.filter(({ kind }) => kind === "bar").map(({ name }) => name);
  const even = evenDates(days);
  if (!even || !days.every(isDay)) return null;
  const years = new Set(days.map((day) => String(day).slice(0, 4)));
  const withYear = years.size > 1 && even.step !== "year";
  const step: DateStep = even.step;
  return ({ name }) =>
    isDay(name) ? write.range(name, lastDayOf(name, step), withYear) : write.of(undefined)(name);
}

export function barsSayer({
  crossing,
  subject,
  named,
  column,
  say,
  write,
  chosen,
  goodWhen,
  words,
}: {
  crossing: Pick<Crossing, "whole" | "bars" | "hidden">;
  subject: string;
  /** What the part they are compared by is called. */
  named: string;
  /** That of what each bar is of. */
  column: WidgetColumn | undefined;
  say: Sayer;
  write: Writers;
  chosen: PercentBarsOptions;
  goodWhen: GoodWhen;
  words: {
    readonly points: (value: string) => string;
    /** What the distance to the share of everything is called. */
    readonly versus: string;
  };
}): BarsSayer {
  const { whole, bars, hidden } = crossing;
  const nameOf = write.of(column);
  const round = write.of(ROUND);
  const dates = datesOf([...bars, ...hidden], write);
  const total = whole ? (cellOf(whole, subject)?.share ?? null) : null;
  const name = (bar: Bar): string => {
    if (bar.kind === "whole") return say.total;
    if (bar.kind === "rest") {
      const others = chosen.restName.trim() || say.t("others");
      return say.t("rest", { name: others, count: say.count(bar.count) });
    }
    return dates ? dates(bar) : nameOf(bar.name);
  };
  const points = (share: number | null, from: number | null): Written => {
    if (share === null || from === null) return PLAIN;
    const { text, change } = write.change(
      SHARE,
      DEFAULT_FORM,
      share,
      from,
      undefined,
      chosen.changeDecimals ?? undefined,
    );
    const tone: FigureTone = toneOf(change, goodWhen);
    return { text: words.points(text), tone, word: null };
  };
  const head = (own: string, before: string) => (key: FigureKey) =>
    ({
      value: () => named,
      before: () => before,
      whole: () => words.versus,
      points: () => own,
      change: () => own,
      percent: () => own,
    })[key]();
  const cells: Readonly<Record<FigureKey, (told: Told) => Written>> = {
    value: ({ cell }) =>
      cell?.now.value == null ? PLAIN : { ...PLAIN, text: say.value(cell.now), tone: "plain" },
    before: ({ cell }) =>
      cell?.before.value == null ? PLAIN : { ...PLAIN, text: say.value(cell.before) },
    whole: ({ bar, cell }) =>
      // How far it is from all of them is neither good nor bad.
      bar.kind === "whole" ? PLAIN : { ...points(cell?.share ?? null, total), tone: "quiet" },
    points: ({ cell }) => points(cell?.share ?? null, cell?.was ?? null),
    change: ({ cell }) => {
      if (!cell) return PLAIN;
      const { amount, tone, word } = say.change(cell);
      return { text: amount ?? "", tone, word };
    },
    percent: ({ cell }) => {
      if (!cell) return PLAIN;
      const { percent, tone } = say.change(cell);
      return { text: percent ?? "", tone, word: null };
    },
  };
  return {
    name,
    share: (cell) => (cell?.share == null ? "" : say.share(cell.share)),
    round: (cell) => (cell?.share == null ? "" : round(cell.share)),
    points,
    whole: total,
    head: head(say.head("change"), say.before),
    brief: head(say.brief("change"), say.brief("before")),
    cell: (key, told) => cells[key](told),
  };
}

/** What stands out of the bars, in the order that was chosen; what has no figure is not said. */
export function barFacts(
  { bars, hidden, whole }: Crossing,
  subject: string,
  say: Sayer,
  tells: BarsSayer,
  chosen: PercentBarsOptions,
  /** It is not in a bar of its own. */
  withTotal: boolean,
): readonly Fact[] {
  const { t } = say;
  const own = [...bars.filter(({ kind }) => kind === "bar"), ...hidden];
  const shareOf = (bar: Bar) => cellOf(bar, subject)?.share ?? null;
  const moved = (bar: Bar): number => {
    const cell = cellOf(bar, subject);
    return cell?.share == null || cell.was === null ? 0 : cell.share - cell.was;
  };
  const most = (of: (bar: Bar) => number) =>
    own.reduce<Bar | null>((best, bar) => (of(bar) > (best ? of(best) : 0) ? bar : best), null);
  const one = (bar: Bar): Pick<Fact, "figure" | "named" | "parts"> => ({
    figure: tells.name(bar),
    named: true,
    parts: [bar.key],
  });
  const ways = (way: 1 | -1): Omit<Fact, "key"> | null => {
    const bar = most((each) => way * moved(each));
    const cell = bar && cellOf(bar, subject);
    if (!bar || !cell) return null;
    const { text, tone } = tells.points(cell.share, cell.was);
    const sign = chosen.against === "change" ? (way > 0 ? "added" : "gone") : null;
    return { label: t(way > 0 ? "up" : "down"), ...one(bar), detail: text, tone, sign };
  };
  const against = (way: 1 | -1): Omit<Fact, "key"> | null => {
    const all = tells.whole;
    if (all === null || own.length < 3) return null;
    const list = own.filter((bar) => way * ((shareOf(bar) ?? all) - all) > 0);
    const [only] = list;
    if (!only || list.length === own.length) return null;
    return {
      label: t(way > 0 ? "over" : "under", { value: say.share(all) }),
      ...(list.length === 1
        ? one(only)
        : {
            figure: t("of", { count: say.count(list.length), total: say.count(own.length) }),
            named: false,
            parts: list.map(({ key }) => key),
          }),
      detail: "",
      tone: "quiet",
      sign: null,
    };
  };
  const largest = (): Omit<Fact, "key"> | null => {
    const bar = own.length < 2 ? null : most((each) => shareOf(each) ?? 0);
    if (!bar) return null;
    const detail = tells.share(cellOf(bar, subject));
    return { label: t("largest"), ...one(bar), detail, tone: "quiet", sign: null };
  };
  const found = {
    up: () => ways(1),
    down: () => ways(-1),
    largest,
    // Each bar is a whole on its own: none of them makes half of another.
    half: () => null,
    over: () => against(1),
    under: () => against(-1),
  };
  const all = whole && cellOf(whole, subject);
  const total: readonly Fact[] =
    withTotal && all?.share != null
      ? [
          {
            key: "whole",
            label: say.total,
            figure: say.share(all.share),
            named: false,
            detail: tells.points(all.share, all.was).text,
            tone: tells.points(all.share, all.was).tone,
            sign: null,
            parts: [],
          },
        ]
      : [];
  return [
    ...total,
    ...chosen.facts.flatMap(({ says, name, detail }) => {
      const fact = found[says]();
      if (!fact) return [];
      return [{ ...fact, key: says, label: name || fact.label, detail: detail ? fact.detail : "" }];
    }),
  ];
}

/**
 * The file of the sample (ADR 0304): invented sales, one row per day, store and product. With the
 * same dates, language and currency the same file always comes out, so a test can announce it.
 */
import { currencyDecimals, roundAsWritten } from "@mixto/core/format";
import type { SampleContent } from "./content";

const DAY_MS = 86_400_000;
const WEEK = 7;
/** Weeks the page opens with. The ones before them, as many, are what it compares with. */
export const SHOWN_WEEKS = 12;
/** A whole year and what is shown, so that comparing with last year also has something to say. */
const TOTAL_WEEKS = 52 + SHOWN_WEEKS;

export interface SampleDates {
  /** The first day of the file. */
  readonly first: string;
  /** The first and the last day the page opens with. */
  readonly from: string;
  readonly to: string;
}

const dateOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const timeOf = (day: string): number => Date.parse(`${day}T00:00:00Z`);

/**
 * Whole weeks, up to the last one that is over in `today`. A week cut in half would look like a
 * fall in the last point of the chart.
 */
export function sampleDates(today: string, weekStart: number, weeks = TOTAL_WEEKS): SampleDates {
  const now = timeOf(today);
  // 1 is Monday and 7 is Sunday, like in the workspace.
  const weekday = new Date(now).getUTCDay() || WEEK;
  const thisWeek = now - ((weekday - weekStart + WEEK) % WEEK) * DAY_MS;
  return {
    first: dateOf(thisWeek - weeks * WEEK * DAY_MS),
    from: dateOf(thisWeek - SHOWN_WEEKS * WEEK * DAY_MS),
    to: dateOf(thisWeek - DAY_MS),
  };
}

/**
 * The decimals an amount of that currency is written with. A price of 24.90 in a currency without
 * cents would be loose change: there it is multiplied by a thousand.
 */
export function amountsOf(currency: string): { decimals: number; priceScale: number } {
  const decimals = currencyDecimals(currency);
  return { decimals, priceScale: decimals === 0 ? 1000 : 1 };
}

/** A series of numbers between 0 and 1 that is always the same (mulberry32). */
function seriesFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function pick<T extends { readonly weight: number }>(options: readonly T[], at: number): T {
  const total = options.reduce((sum, option) => sum + option.weight, 0);
  let left = at * total;
  for (const option of options) {
    left -= option.weight;
    if (left < 0) return option;
  }
  const last = options.at(-1);
  if (last === undefined) throw new Error("There is nothing to pick from");
  return last;
}

/** Saturday and Sunday sell more, and the end of the year too. */
function seasonOf(time: number): number {
  const date = new Date(time);
  const weekend = date.getUTCDay() % 6 === 0 ? 1.45 : 1;
  const month = date.getUTCMonth();
  return weekend * (month === 11 ? 1.3 : month === 10 ? 1.12 : 1);
}

const cell = (text: string): string =>
  /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;

export function sampleFile(content: SampleContent, dates: SampleDates, currency: string): string {
  const { decimals, priceScale } = amountsOf(currency);
  const written = (amount: number) => String(roundAsWritten(amount, decimals));
  const { columns, stores, channels, products } = content;
  const next = seriesFrom(20_304);
  const start = timeOf(dates.first);
  const days = Math.round((timeOf(dates.to) - start) / DAY_MS) + 1;
  const lines = [
    [
      columns.day,
      columns.week,
      columns.store,
      columns.channel,
      columns.category,
      columns.product,
      columns.units,
      columns.sales,
      columns.margin,
      columns.goal,
    ].join(","),
  ];
  for (let i = 0; i < days; i += 1) {
    const time = start + i * DAY_MS;
    const day = dateOf(time);
    const week = dateOf(time - (i % WEEK) * DAY_MS);
    const season = seasonOf(time);
    for (const store of stores) {
      const size = store.size * season;
      const trend = 1 + store.growth * (i / days);
      for (const product of products) {
        // Always the same three numbers per row: a row without sales does not move the next ones.
        const noise = 0.55 + next() * 0.9;
        const channel = pick(channels, next());
        const discount = next() < 0.18 ? 0.88 : 1;
        const price = product.price * priceScale;
        const units = Math.round(product.pace * size * trend * noise);
        // The goal asks the same of every store: 12% more than what it sold when it started.
        const goal = product.pace * size * 1.12 * price * 0.98;
        const sales = units * price * discount;
        const margin = sales - units * price * (1 - product.margin);
        lines.push(
          [
            day,
            week,
            cell(store.name),
            cell(channel.name),
            cell(product.category),
            cell(product.name),
            String(units),
            written(sales),
            written(margin),
            written(goal),
          ].join(","),
        );
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

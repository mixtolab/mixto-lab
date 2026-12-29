/**
 * Sales abroad: orders of branches in other local times and other currencies, with an exchange rate
 * that varies over time (ADR 0219). The currencies, their codes (of the X series, which is of no
 * country), the branches and their time rules are made up.
 *
 * It brings on purpose what breaks a data model: the local day is not the UTC day, there are branch
 * codes written differently and one that does not exist, products that do not match, currency not
 * noted and days without an exchange rate (weekends and some loose day). The base currency has no
 * exchange rate rows: an inner join loses those orders.
 */
import type { ResolvedConfig } from "./config";
import { demandPercent } from "./demand";
import type { Catalog } from "./dimensions";
import { formatMoney } from "./money";
import { rngFor } from "./rng";
import type { Row } from "./schema";
import {
  type ClockRule,
  createClock,
  formatDate,
  formatInstant,
  MINUTES_PER_DAY,
  weekday,
} from "./time";

/** The decimals of the exchange rate: units of the base currency per one unit of the other. */
export const RATE_DECIMALS = 6;
const RATE_SCALE = 10 ** RATE_DECIMALS;

interface Currency {
  readonly code: string;
  readonly name: string;
  /** `null`: those of the base currency, which the configuration says. */
  readonly decimals: number | null;
  /** Base units per one unit, in millionths, at the start of the history. */
  readonly rate: number;
}

/**
 * The currencies of the made-up company, like its brands: the base and three that are of no
 * country. How many decimals the base has is still said by the configuration.
 */
const HOME: Currency = { code: "XAA", name: "Ilvarino", decimals: null, rate: RATE_SCALE };
// Without decimals and very small.
const COAST: Currency = { code: "XQB", name: "Corona de la costa", decimals: 0, rate: 7_100 };
// With three decimals and larger than the base.
const DINAR: Currency = { code: "XCC", name: "Dinar de Orvela", decimals: 3, rate: 2_850_000 };
const FRANC: Currency = {
  code: "XDD",
  name: "Franco del archipiélago",
  decimals: 2,
  rate: 620_000,
};

export const CURRENCIES: readonly Currency[] = [HOME, COAST, DINAR, FRANC];
/** The currency the company reports in: it has no exchange rates. */
export const BASE_CURRENCY = HOME.code;

interface Site {
  readonly id: number;
  readonly code: string;
  readonly name: string;
  readonly currency: string;
  readonly clock: ClockRule;
}

export const SITES: readonly Site[] = [
  // Thirteen hours ahead: almost half a day falls on another UTC date.
  {
    id: 1,
    code: "EX-01",
    name: "Puerto Lejano",
    currency: COAST.code,
    clock: { offsetMinutes: 780 },
  },
  {
    id: 2,
    code: "EX-02",
    name: "Bahía del Poniente",
    currency: DINAR.code,
    clock: { offsetMinutes: -600 },
  },
  // With a clock change the reverse of the northern hemisphere: it starts in September.
  {
    id: 3,
    code: "EX-03",
    name: "Cabo Austral",
    currency: FRANC.code,
    clock: {
      offsetMinutes: -240,
      daylight: {
        offsetMinutes: -180,
        starts: { month: 9, week: 1, weekday: 6, hour: 2 },
        ends: { month: 4, week: 1, weekday: 6, hour: 3 },
      },
    },
  },
  // Half an hour of offset.
  {
    id: 4,
    code: "EX-04",
    name: "Meseta Media",
    currency: COAST.code,
    clock: { offsetMinutes: 330 },
  },
  {
    id: 5,
    code: "EX-05",
    name: "Isla Serena",
    currency: HOME.code,
    clock: { offsetMinutes: 0 },
  },
];

/** The code no branch has. */
export const UNKNOWN_SITE_CODE = "EX-99";

export function currencyDecimals(code: string, baseDecimals: number): number {
  const currency = CURRENCIES.find((c) => c.code === code);
  if (currency === undefined) throw new Error(`No existe la moneda "${code}"`);
  return currency.decimals ?? baseDecimals;
}

export function currencyRows(baseDecimals: number): Row[] {
  return CURRENCIES.map((c) => [c.code, c.name, c.decimals ?? baseDecimals]);
}

export function siteRows(): Row[] {
  return SITES.map((s) => [
    s.id,
    s.code,
    s.name,
    s.currency,
    s.clock.offsetMinutes,
    s.clock.daylight?.offsetMinutes ?? null,
  ]);
}

/** How many days before the history the exchange rates start: the first day already has one. */
const RATE_LEAD_DAYS = 7;

/**
 * The rate of each business day, per currency. It is a walk that comes only from the seed and the
 * day: a later cutoff brings the same rows and adds the new ones. That of a day is published at
 * 00:00 UTC of the previous day, before that day starts in any branch.
 */
export function rateRows({ config, firstDay, cutoff }: ResolvedConfig): Row[] {
  const last = Math.floor(cutoff / MINUTES_PER_DAY) + 1;
  const rates = CURRENCIES.filter((c) => c.code !== BASE_CURRENCY).map((c) => ({ ...c }));
  const rows: Row[] = [];
  for (let day = firstDay - RATE_LEAD_DAYS; day <= last; day += 1) {
    for (const currency of rates) {
      const rng = rngFor(config.seed, "cambio", currency.code, day);
      const step = rng.int(-60, 62);
      const current = currency.rate + Math.trunc((currency.rate * step) / 10_000);
      const published = current > 0 ? current : currency.rate;
      (currency as { rate: number }).rate = published;
      const skipped = day >= firstDay && rng.chance(10);
      if (weekday(day) >= 5 || skipped) continue;
      rows.push([formatDate(day), currency.code, formatMoney(published, RATE_DECIMALS)]);
    }
  }
  return rows;
}

/** Weight of each local hour: sales also happen at night, where the UTC date differs more. */
const HOUR_WEIGHTS = [
  2, 1, 1, 1, 1, 1, 2, 3, 4, 6, 7, 8, 10, 9, 7, 7, 8, 10, 12, 12, 10, 8, 6, 4,
] as const;

/**
 * The orders of a branch on a local day. All the randomness of an order is drawn before looking at
 * whether it already arrived: that way a later cutoff does not change those already there.
 */
function ordersOf(resolved: ResolvedConfig, catalog: Catalog, site: Site, day: number): Row[] {
  const { config, cutoff } = resolved;
  const clock = createClock(site.clock);
  const rng = rngFor(config.seed, "exterior", site.id, day);
  const count = Math.max(
    0,
    Math.trunc((config.size.ticketsPerStoreDay * demandPercent(day, true)) / 100) + rng.int(-1, 1),
  );
  const decimals = currencyDecimals(site.currency, config.currencyDecimals);
  const startRate = CURRENCIES.find((c) => c.code === site.currency)?.rate ?? RATE_SCALE;
  const rows: Row[] = [];
  for (let position = 1; position <= count; position += 1) {
    const soldAt = clock.dayStart(day) + rng.weighted(HOUR_WEIGHTS) * 60 + rng.int(0, 59);
    const delay = rng.chance(30) ? MINUTES_PER_DAY * rng.int(2, 6) : rng.int(1, 20);
    const units = rng.chance(40) ? -rng.int(1, 2) : rng.int(1, 5);
    const product = rng.pick(catalog.products);
    const codeDice = rng.int(0, 999);
    const code =
      codeDice < 10
        ? UNKNOWN_SITE_CODE
        : codeDice < 50
          ? site.code.toLowerCase()
          : codeDice < 80
            ? ` ${site.code} `
            : site.code;
    // Without a noted currency only when the branch says which it is: if not, there would be no way
    // of knowing it.
    const withoutCurrency = rng.chance(50) && code !== UNKNOWN_SITE_CODE;
    const productDice = rng.int(0, 999);
    const productCode =
      productDice < 30 ? null : productDice < 45 ? `ZZ-${rng.int(1000, 9999)}` : product.code;
    const loadedAt = soldAt + delay;
    if (loadedAt > cutoff) continue;
    // The list price, moved to the branch currency with the rate of the start.
    const unit = Math.trunc(
      (product.price * 10 ** decimals * RATE_SCALE) / (startRate * 10 ** config.currencyDecimals),
    );
    const local = clock.local(soldAt);
    rows.push([
      `X${site.id}-${formatDate(day).replaceAll("-", "")}-${position}`,
      code,
      formatInstant(soldAt),
      formatDate(local.day),
      local.hour,
      withoutCurrency ? null : site.currency,
      productCode,
      units,
      formatMoney(unit * units, decimals),
      formatInstant(loadedAt),
    ]);
  }
  return rows;
}

/** The orders of the whole history, one day of one branch at a time. */
export function* internationalOrders(resolved: ResolvedConfig, catalog: Catalog): Generator<Row[]> {
  // A branch that is ahead is already on the next day when the cutoff arrives.
  const last = Math.floor(resolved.cutoff / MINUTES_PER_DAY) + 1;
  for (let day = resolved.firstDay; day <= last; day += 1) {
    for (const site of SITES) yield ordersOf(resolved, catalog, site, day);
  }
}

/**
 * What defines a run. With the same configuration the same comes out, byte for byte. There is
 * nothing taken from the machine: not the clock, the time zone or the currency.
 */
import { type ClockRule, createClock, parseDate, parseInstant } from "./time";

/**
 * The version of the configuration document (that of the manifest goes apart, in `generate.ts`).
 */
export const SCHEMA_VERSION = 1;

export interface Size {
  readonly stores: number;
  readonly products: number;
  /** Receipts of one store on a normal day. */
  readonly ticketsPerStoreDay: number;
  /** Variants with a daily inventory snapshot in each store. */
  readonly stockedVariants: number;
  readonly customers: number;
}

export const SIZES = {
  /** That of the tests: of the order of 100 thousand sales lines in four years. */
  chico: { stores: 10, products: 60, ticketsPerStoreDay: 3, stockedVariants: 3, customers: 300 },
  mediano: {
    stores: 40,
    products: 600,
    ticketsPerStoreDay: 25,
    stockedVariants: 30,
    customers: 20_000,
  },
  /** Tens of millions of lines. It asks for disk and time (docs, ADR 0152). */
  completo: {
    stores: 120,
    products: 2000,
    ticketsPerStoreDay: 90,
    stockedVariants: 120,
    customers: 400_000,
  },
} as const satisfies Record<string, Size>;

const LIMITS: Record<keyof Size, readonly [number, number]> = {
  // With fewer than ten the one that opens, the one that closes, the remodeled one and those that
  // change chain do not fit at once.
  stores: [10, 2000],
  products: [20, 20_000],
  ticketsPerStoreDay: [1, 2000],
  stockedVariants: [1, 2000],
  customers: [20, 1_000_000],
};

export interface Config {
  readonly seed: string;
  /** First day of the history. */
  readonly from: string;
  /** The instant at which the data is looked at: only what was loaded until then exists. */
  readonly cutoff: string;
  readonly clock: ClockRule;
  /** Decimals of the installation's currency: from 0 to 3. */
  readonly currencyDecimals: number;
  readonly size: Size;
  /**
   * The day whose sales never arrived. If not said, the 1400th of the history: about two months
   * before the end of four years. It does not depend on the cutoff, so that a later cutoff changes
   * nothing.
   */
  readonly missingDay?: string;
}

const MIN_HISTORY_DAYS = 28;
const MAX_HISTORY_DAYS = 3660;
const DEFAULT_MISSING_OFFSET = 1400;

export interface ResolvedConfig {
  readonly config: Config;
  readonly firstDay: number;
  readonly cutoff: number;
  /** The local date of the cutoff: the day in progress. */
  readonly lastDay: number;
  readonly missingDay: number;
}

function integerBetween(value: unknown, min: number, max: number, name: string): void {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw new Error(`${name} debe ser un entero entre ${min} y ${max}`);
  }
}

/**
 * Checks a configuration and calculates what comes out of it. Throws with the field that does not
 * serve.
 */
export function resolveConfig(config: Config): ResolvedConfig {
  if (typeof config.seed !== "string" || config.seed === "") {
    throw new Error("seed: falta la semilla");
  }
  const { clock: rule } = config;
  integerBetween(rule.offsetMinutes, -840, 840, "clock.offsetMinutes");
  if (rule.daylight) {
    integerBetween(
      rule.daylight.offsetMinutes - rule.offsetMinutes,
      1,
      60,
      "clock.daylight: el adelanto en minutos",
    );
    for (const key of ["starts", "ends"] as const) {
      const change = rule.daylight[key];
      integerBetween(change.month, 1, 12, `clock.daylight.${key}.month`);
      if (![1, 2, 3, 4, -1].includes(change.week)) {
        throw new Error(`clock.daylight.${key}.week debe ser 1, 2, 3, 4 o -1`);
      }
      integerBetween(change.weekday, 0, 6, `clock.daylight.${key}.weekday`);
      integerBetween(change.hour, 1, 4, `clock.daylight.${key}.hour`);
    }
  }
  integerBetween(config.currencyDecimals, 0, 3, "currencyDecimals");
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    integerBetween(config.size[key as keyof Size], min, max, `size.${key}`);
  }
  const firstDay = parseDate(config.from);
  const cutoff = parseInstant(config.cutoff);
  const lastDay = createClock(rule).local(cutoff).day;
  integerBetween(
    lastDay - firstDay,
    MIN_HISTORY_DAYS,
    MAX_HISTORY_DAYS,
    "cutoff: los días de historia",
  );
  const missingDay =
    config.missingDay === undefined
      ? firstDay + DEFAULT_MISSING_OFFSET
      : parseDate(config.missingDay);
  return { config, firstDay, cutoff, lastDay, missingDay };
}

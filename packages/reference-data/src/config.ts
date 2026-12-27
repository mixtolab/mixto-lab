/**
 * Lo que define una corrida. Con la misma configuración sale lo mismo, byte a byte. No hay nada
 * que se tome del equipo: ni el reloj, ni la zona horaria, ni la moneda.
 */
import { type ClockRule, createClock, parseDate, parseInstant } from "./time";

/** La versión del documento de configuración (la del manifiesto va aparte, en `generate.ts`). */
export const SCHEMA_VERSION = 1;

export interface Size {
  readonly stores: number;
  readonly products: number;
  /** Boletas de una tienda en un día normal. */
  readonly ticketsPerStoreDay: number;
  /** Variantes con foto diaria de inventario en cada tienda. */
  readonly stockedVariants: number;
  readonly customers: number;
}

export const SIZES = {
  /** La de las pruebas: del orden de 100 mil líneas de venta en cuatro años. */
  chico: { stores: 10, products: 60, ticketsPerStoreDay: 3, stockedVariants: 3, customers: 300 },
  mediano: {
    stores: 40,
    products: 600,
    ticketsPerStoreDay: 25,
    stockedVariants: 30,
    customers: 20_000,
  },
  /** Decenas de millones de líneas. Pide disco y tiempo (docs, ADR 0152). */
  completo: {
    stores: 120,
    products: 2000,
    ticketsPerStoreDay: 90,
    stockedVariants: 120,
    customers: 400_000,
  },
} as const satisfies Record<string, Size>;

const LIMITS: Record<keyof Size, readonly [number, number]> = {
  // Con menos de diez no caben a la vez la que abre, la que cierra, la remodelada y las que
  // cambian de cadena.
  stores: [10, 2000],
  products: [20, 20_000],
  ticketsPerStoreDay: [1, 2000],
  stockedVariants: [1, 2000],
  customers: [20, 1_000_000],
};

export interface Config {
  readonly seed: string;
  /** Primer día de la historia. */
  readonly from: string;
  /** El instante en que se miran los datos: solo existe lo cargado hasta entonces. */
  readonly cutoff: string;
  readonly clock: ClockRule;
  /** Decimales de la moneda de la instalación: de 0 a 3. */
  readonly currencyDecimals: number;
  readonly size: Size;
  /**
   * El día cuya venta nunca llegó. Si no se dice, el 1400 de la historia: unos dos meses antes
   * del final de cuatro años. No depende del corte, para que un corte posterior no cambie nada.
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
  /** La fecha local del corte: el día en curso. */
  readonly lastDay: number;
  readonly missingDay: number;
}

function integerBetween(value: unknown, min: number, max: number, name: string): void {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw new Error(`${name} debe ser un entero entre ${min} y ${max}`);
  }
}

/** Revisa una configuración y calcula lo que sale de ella. Lanza con el campo que no sirve. */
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

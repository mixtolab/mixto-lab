/**
 * La venta en el exterior: pedidos de sucursales en otras horas locales y otras monedas, con un
 * tipo de cambio que varía en el tiempo (ADR 0219). Las monedas, sus códigos (de la serie X, que
 * no es de ningún país), las sucursales y sus reglas de hora son inventados.
 *
 * Trae a propósito lo que rompe un modelo de datos: el día local no es el día UTC, hay códigos de
 * sucursal escritos distinto y uno que no existe, productos que no calzan, moneda sin anotar y
 * días sin tipo de cambio (los fines de semana y algún día suelto). La moneda base no tiene
 * filas de tipo de cambio: una unión por dentro pierde esos pedidos.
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

/** Los decimales del tipo de cambio: unidades de la moneda base por una unidad de la otra. */
export const RATE_DECIMALS = 6;
const RATE_SCALE = 10 ** RATE_DECIMALS;

interface Currency {
  readonly code: string;
  readonly name: string;
  /** `null`: los de la moneda base, que dice la configuración. */
  readonly decimals: number | null;
  /** Unidades base por una unidad, en millonésimas, al empezar la historia. */
  readonly rate: number;
}

/**
 * Las monedas de la empresa inventada, como sus marcas: la base y tres que no son de ningún país.
 * Cuántos decimales tiene la base lo sigue diciendo la configuración.
 */
const HOME: Currency = { code: "XAA", name: "Ilvarino", decimals: null, rate: RATE_SCALE };
// Sin decimales y muy chica.
const COAST: Currency = { code: "XQB", name: "Corona de la costa", decimals: 0, rate: 7_100 };
// Con tres decimales y más grande que la base.
const DINAR: Currency = { code: "XCC", name: "Dinar de Orvela", decimals: 3, rate: 2_850_000 };
const FRANC: Currency = {
  code: "XDD",
  name: "Franco del archipiélago",
  decimals: 2,
  rate: 620_000,
};

export const CURRENCIES: readonly Currency[] = [HOME, COAST, DINAR, FRANC];
/** La moneda en que informa la empresa: no lleva tipos de cambio. */
export const BASE_CURRENCY = HOME.code;

interface Site {
  readonly id: number;
  readonly code: string;
  readonly name: string;
  readonly currency: string;
  readonly clock: ClockRule;
}

export const SITES: readonly Site[] = [
  // Trece horas adelante: casi medio día cae en otra fecha UTC.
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
  // Con cambio de hora al revés que en el hemisferio norte: empieza en septiembre.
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
  // Media hora de desfase.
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

/** El código que ninguna sucursal tiene. */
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

/** Cuántos días antes de la historia empiezan los tipos de cambio: el primer día ya tiene uno. */
const RATE_LEAD_DAYS = 7;

/**
 * El tipo de cada día hábil, por moneda. Es un paseo que sale solo de la semilla y del día: un
 * corte posterior trae las mismas filas y suma las nuevas. El de un día se publica a las 00:00
 * UTC del día anterior, antes de que ese día empiece en cualquier sucursal.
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

/** Peso de cada hora local: se vende también de noche, donde la fecha UTC se separa más. */
const HOUR_WEIGHTS = [
  2, 1, 1, 1, 1, 1, 2, 3, 4, 6, 7, 8, 10, 9, 7, 7, 8, 10, 12, 12, 10, 8, 6, 4,
] as const;

/**
 * Los pedidos de una sucursal en un día local. Todo el azar de un pedido se saca antes de mirar
 * si ya llegó: así un corte posterior no cambia los que ya estaban.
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
    // Sin moneda anotada solo cuando la sucursal dice cuál es: si no, no habría cómo saberlo.
    const withoutCurrency = rng.chance(50) && code !== UNKNOWN_SITE_CODE;
    const productDice = rng.int(0, 999);
    const productCode =
      productDice < 30 ? null : productDice < 45 ? `ZZ-${rng.int(1000, 9999)}` : product.code;
    const loadedAt = soldAt + delay;
    if (loadedAt > cutoff) continue;
    // El precio de lista, pasado a la moneda de la sucursal con el tipo del comienzo.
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

/** Los pedidos de toda la historia, un día de una sucursal a la vez. */
export function* internationalOrders(resolved: ResolvedConfig, catalog: Catalog): Generator<Row[]> {
  // Una sucursal adelantada ya está en el día siguiente cuando llega el corte.
  const last = Math.floor(resolved.cutoff / MINUTES_PER_DAY) + 1;
  for (let day = resolved.firstDay; day <= last; day += 1) {
    for (const site of SITES) yield ordersOf(resolved, catalog, site, day);
  }
}

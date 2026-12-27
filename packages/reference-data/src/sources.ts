/**
 * Las otras fuentes, cada una con su frescura y sus mañas: tráfico (llega al día siguiente, con
 * horas repetidas), dotación (llega una vez por semana, con las horas escritas como texto),
 * inventario (una foto al día) y presupuestos (una planilla mensual por cadena y marca).
 */
import { holidayOn } from "./calendar";
import { demandPercent } from "./demand";
import {
  BRANDS,
  BUDGET_BRAND_NAMES,
  BUDGET_CHAIN_NAMES,
  CHAINS,
  CHANNELS,
  chainOn,
  isOpen,
  type Store,
  trafficStoreName,
} from "./dimensions";
import { formatMoney } from "./money";
import { rngFor } from "./rng";
import type { SalesContext } from "./sales";
import type { Row } from "./schema";
import { civilDate, dayNumber, formatDate, formatInstant, lastDayOfMonth, weekday } from "./time";

const STORE_HOURS = CHANNELS[0]?.hours ?? [];
const DUPLICATE_PER_MIL = 12;
const NULL_VISITS_PER_MIL = 10;

const opensThatDay = (store: Store, day: number): boolean =>
  isOpen(store, day) && holidayOn(day)?.storesClosed !== true;

const sellingHours = (): number[] =>
  STORE_HOURS.flatMap((weight, hour) => (weight > 0 ? [hour] : []));

export interface TrafficPartition {
  readonly rows: readonly Row[];
  /** Las visitas contando una sola vez cada hora repetida. */
  readonly uniqueVisits: number;
}

export function trafficDay(context: SalesContext, store: Store, day: number): TrafficPartition {
  const { resolved, clock } = context;
  const loadedAt = clock.dayStart(day + 1) + 7 * 60;
  if (!opensThatDay(store, day) || loadedAt > resolved.cutoff) {
    return { rows: [], uniqueVisits: 0 };
  }
  const rng = rngFor(resolved.config.seed, "trafico", store.id, day);
  const daily = Math.trunc(
    (resolved.config.size.ticketsPerStoreDay * demandPercent(day, false) * rng.int(300, 600)) /
      10_000,
  );
  const total = STORE_HOURS.reduce((sum, weight) => sum + weight, 0);
  let uniqueVisits = 0;
  const rows: Row[] = sellingHours().map((hour) => {
    const expected = Math.trunc((daily * (STORE_HOURS[hour] ?? 0)) / total);
    // A veces el contador falla y la hora llega sin dato.
    const visits = rng.chance(NULL_VISITS_PER_MIL) ? null : expected + rng.int(0, 3);
    uniqueVisits += visits ?? 0;
    return [trafficStoreName(store), formatDate(day), hour, visits, formatInstant(loadedAt)];
  });
  // El envío repetido: las mismas horas otra vez, una hora después.
  if (rng.chance(DUPLICATE_PER_MIL) && loadedAt + 60 <= resolved.cutoff) {
    const again = formatInstant(loadedAt + 60);
    rows.push(...rows.map((row): Row => [...row.slice(0, 4), again]));
  }
  return { rows, uniqueVisits };
}

export interface StaffingPartition {
  readonly rows: readonly Row[];
  readonly personHours: number;
  readonly loadedAt: number;
}

export function staffingDay(context: SalesContext, store: Store, day: number): StaffingPartition {
  const { resolved, clock } = context;
  // Llega el lunes siguiente, toda la semana junta.
  const loadedAt = clock.dayStart(day + 7 - weekday(day)) + 9 * 60;
  if (!opensThatDay(store, day) || loadedAt > resolved.cutoff) {
    return { rows: [], personHours: 0, loadedAt };
  }
  const rng = rngFor(resolved.config.seed, "dotacion", store.id, day);
  let personHours = 0;
  const rows = sellingHours().map((hour): Row => {
    const people = rng.int(2, 7);
    personHours += people;
    const worked = rng.chance(15)
      ? null
      : rng.chance(500)
        ? String(people)
        : `${people - 1},${rng.pick([25, 50, 75])}`;
    // El código viene con prefijo, no como en la tabla de tiendas.
    return [`T-${store.code}`, formatDate(day), hour, people, worked, formatInstant(loadedAt)];
  });
  return { rows, personHours, loadedAt };
}

export interface InventoryPartition {
  readonly rows: readonly Row[];
  readonly units: number;
}

export function inventoryDay(context: SalesContext, store: Store, day: number): InventoryPartition {
  const { resolved, clock, catalog } = context;
  const loadedAt = clock.dayStart(day + 1) + 5 * 60;
  // La foto se toma también en un feriado y durante una remodelación no.
  if (!isOpen(store, day) || loadedAt > resolved.cutoff) return { rows: [], units: 0 };
  const count = Math.min(resolved.config.size.stockedVariants, catalog.variants.length);
  const first = (store.id * 31) % catalog.variants.length;
  let units = 0;
  const rows: Row[] = [];
  for (let position = 0; position < count; position += 1) {
    const variant = ((first + position) % catalog.variants.length) + 1;
    const base = rngFor(resolved.config.seed, "surtido", store.id, variant);
    const full = base.int(8, 60);
    const perDay = base.int(1, 4);
    const cycle = (day + base.int(0, 13)) % 14;
    const noise = rngFor(resolved.config.seed, "inventario", store.id, variant, day).int(-2, 2);
    // Baja cada día y se repone cada catorce. A veces queda en negativo, como en un sistema real.
    const stock = Math.max(-2, full - cycle * perDay + noise);
    units += stock;
    rows.push([formatDate(day), store.id, variant, stock, formatInstant(loadedAt)]);
  }
  return { rows, units };
}

export interface BudgetMonth {
  readonly rows: readonly Row[];
  /** En unidades mínimas de la moneda. */
  readonly amount: number;
}

/** El presupuesto de un mes: un importe por cadena y marca, sin detalle de días ni de tiendas. */
export function budgetMonth(context: SalesContext, year: number, month: number): BudgetMonth {
  const { resolved, clock, stores, catalog } = context;
  const { config } = resolved;
  const first = dayNumber(year, month, 1);
  const last = lastDayOfMonth(year, month);
  // La planilla de un año se carga antes de que empiece.
  const loadedAt = clock.dayStart(dayNumber(year - 1, 12, 12)) + 12 * 60;
  if (loadedAt > resolved.cutoff) return { rows: [], amount: 0 };
  const averagePrice = Math.trunc(
    catalog.products.reduce((sum, product) => sum + product.price, 0) / catalog.products.length,
  );
  const rows: Row[] = [];
  let total = 0;
  for (let chain = 1; chain <= CHAINS.length; chain += 1) {
    let storeDays = 0;
    for (const store of stores) {
      for (let day = first; day <= last; day += 1) {
        if (isOpen(store, day) && chainOn(store, day) === chain) {
          storeDays += demandPercent(day, false);
        }
      }
    }
    for (let brand = 1; brand <= BRANDS.length; brand += 1) {
      const rng = rngFor(config.seed, "presupuesto", year, month, chain, brand);
      const units = Math.trunc(
        // Unas dos unidades por boleta, repartidas entre las marcas, con 90 a 115 % de meta.
        (storeDays * config.size.ticketsPerStoreDay * 2 * rng.int(90, 115)) /
          (10_000 * BRANDS.length),
      );
      const amount = units * averagePrice;
      total += amount;
      rows.push([
        formatDate(first),
        BUDGET_CHAIN_NAMES[chain - 1] ?? "",
        BUDGET_BRAND_NAMES[brand - 1] ?? "",
        formatMoney(amount, config.currencyDecimals),
        units,
        formatInstant(loadedAt),
      ]);
    }
  }
  return { rows, amount: total };
}

/** Los meses con presupuesto: desde el primero de la historia hasta diciembre del año en curso. */
export function budgetMonths(firstDay: number, lastDay: number): { year: number; month: number }[] {
  const start = civilDate(firstDay);
  const months: { year: number; month: number }[] = [];
  for (let year = start.year; year <= civilDate(lastDay).year; year += 1) {
    for (let month = year === start.year ? start.month : 1; month <= 12; month += 1) {
      months.push({ year, month });
    }
  }
  return months;
}

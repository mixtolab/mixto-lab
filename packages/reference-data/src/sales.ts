/**
 * La venta. Se genera por partes (un canal, una tienda y un día), cada una con su propio azar.
 * De cada boleta salen también sus documentos posteriores (devolución, nota de crédito y
 * corrección), así no hace falta buscar una boleta vieja para devolverla.
 *
 * Cada documento trae el instante en que llegó a la fuente (`loadedAt`). Solo existe lo que llegó
 * hasta el corte: de ahí salen la hora en curso incompleta y los datos que llegan tarde. Una
 * corrida con un corte posterior trae lo mismo que una anterior, sin cambiar nada, y suma lo que
 * llegó después.
 */
import { holidayOn } from "./calendar";
import type { ResolvedConfig } from "./config";
import { demandPercent } from "./demand";
import {
  type Catalog,
  CHANNELS,
  type Channel,
  EMPLOYEES_PER_STORE,
  employeeIdOf,
  isOpen,
  type Store,
} from "./dimensions";
import { percentOf, prorate } from "./money";
import { type Rng, rngFor } from "./rng";
import { type Clock, MINUTES_PER_DAY, weekday } from "./time";

export const DOCUMENT_KINDS = ["venta", "devolucion", "nota_credito", "correccion"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export interface Line {
  readonly variant: number;
  readonly product: number;
  readonly brand: number;
  /** Negativas en lo que vuelve; cero en una nota de crédito. */
  readonly units: number;
  readonly unitPrice: number;
  readonly lineDiscount: number;
  /** La parte del descuento de la boleta que le toca a la línea. */
  readonly ticketDiscount: number;
  readonly net: number;
}

export interface SalesDocument {
  readonly id: string;
  readonly kind: DocumentKind;
  readonly channel: number;
  readonly store: number | null;
  readonly soldAt: number;
  readonly businessDay: number;
  readonly localHour: number;
  readonly origin: string | null;
  readonly customer: number | null;
  readonly employee: number | null;
  readonly lines: readonly Line[];
  readonly loadedAt: number;
}

export interface SalesContext {
  readonly resolved: ResolvedConfig;
  readonly clock: Clock;
  readonly stores: readonly Store[];
  readonly catalog: Catalog;
}

const NORMAL_DELAY = [5, 40] as const;
const LATE_PARTITION_PER_MIL = 20;
const CORRECTION_PER_MIL = 6;
const RETURN_PER_MIL = 35;
const CREDIT_NOTE_PER_MIL = 8;
const EXCHANGE_PER_MIL = 60;
const MAX_RETURN_DAYS = 20;

interface Slots {
  readonly starts: readonly number[];
  readonly weights: readonly number[];
}

/**
 * Los días cuyas horas se recuerdan. Al llegar al tope se olvidan todos y se vuelven a calcular:
 * solo cuesta tiempo. Alcanzan para el día en curso y los de sus devoluciones.
 */
export const SLOT_CACHE_DAYS = 64;
const slotCaches = new WeakMap<Clock, Map<number, Map<readonly number[], Slots>>>();

/** Las horas de un día local en que un canal vende. */
function slotsOf(clock: Clock, day: number, hours: readonly number[]): Slots {
  const days = slotCaches.get(clock) ?? new Map<number, Map<readonly number[], Slots>>();
  slotCaches.set(clock, days);
  if (!days.has(day) && days.size >= SLOT_CACHE_DAYS) days.clear();
  const ofDay = days.get(day) ?? new Map<readonly number[], Slots>();
  days.set(day, ofDay);
  const known = ofDay.get(hours);
  if (known !== undefined) return known;
  const starts: number[] = [];
  const weights: number[] = [];
  // Se recorren las horas que de verdad tiene el día: 23, 24 o 25 con el cambio de hora.
  for (let start = clock.dayStart(day); start < clock.dayStart(day + 1); start += 60) {
    const weight = hours[clock.local(start).hour] ?? 0;
    if (weight > 0) {
      starts.push(start);
      weights.push(weight);
    }
  }
  const slots = { starts, weights };
  ofDay.set(hours, slots);
  return slots;
}

/** Un instante de ese día local, en una hora en que el canal vende. */
function pickInstant(clock: Clock, rng: Rng, day: number, hours: readonly number[]): number {
  const { starts, weights } = slotsOf(clock, day, hours);
  return (starts[rng.weighted(weights)] ?? clock.dayStart(day)) + rng.int(0, 59);
}

/** Cuántas boletas tiene un canal (o una tienda) un día. */
export function ticketCount(
  { resolved }: SalesContext,
  rng: Rng,
  channel: Channel,
  day: number,
): number {
  const { size } = resolved.config;
  const base = channel.hasStore
    ? size.ticketsPerStoreDay * 1000
    : size.ticketsPerStoreDay * size.stores * channel.sharePerMil;
  // En milésimas de boleta; la fracción se resuelve al azar.
  const milli = Math.trunc((base * demandPercent(day, !channel.hasStore)) / 100);
  const jittered = Math.trunc((milli * rng.int(80, 120)) / 100);
  return Math.trunc(jittered / 1000) + (rng.chance(jittered % 1000) ? 1 : 0);
}

function netOf(units: number, unitPrice: number, lineDiscount: number, share: number): number {
  return units * unitPrice - lineDiscount - share;
}

function sellLines(context: SalesContext, rng: Rng, channel: Channel): Line[] {
  const { variants, products } = context.catalog;
  const wholesale = channel.id === 4;
  const count = wholesale ? rng.int(2, 6) : 1 + rng.weighted([50, 28, 14, 8]);
  const drafts = Array.from({ length: count }, () => {
    // Con el menor de dos sorteos, unas variantes venden bastante más que otras.
    const index = Math.min(rng.int(0, variants.length - 1), rng.int(0, variants.length - 1));
    const variant = variants[index];
    const product = variant === undefined ? undefined : products[variant.product - 1];
    if (variant === undefined || product === undefined) throw new Error("Catálogo vacío");
    const units = wholesale ? rng.int(5, 20) : 1 + rng.weighted([85, 12, 3]);
    const unitPrice = wholesale ? percentOf(product.price, 70) : product.price;
    const lineDiscount = rng.chance(120) ? percentOf(units * unitPrice, rng.pick([10, 20, 30])) : 0;
    return {
      variant: variant.id,
      product: product.id,
      brand: product.brand,
      units,
      unitPrice,
      lineDiscount,
    };
  });
  // Un cambio en el mostrador: una línea en negativo dentro de una venta.
  const exchange = channel.id === 1 && drafts.length > 1 && rng.chance(EXCHANGE_PER_MIL);
  if (exchange) {
    const first = drafts[0];
    if (first !== undefined) drafts[0] = { ...first, units: -1, lineDiscount: 0 };
  }
  const bases = drafts.map((line) => line.units * line.unitPrice - line.lineDiscount);
  const ticketDiscount =
    channel.ticketDiscount && !exchange && rng.chance(90)
      ? percentOf(
          bases.reduce((sum, base) => sum + base, 0),
          rng.pick([5, 10, 15]),
        )
      : 0;
  const shares = ticketDiscount === 0 ? bases.map(() => 0) : prorate(ticketDiscount, bases);
  return drafts.map((line, index) => ({
    ...line,
    ticketDiscount: shares[index] ?? 0,
    net: netOf(line.units, line.unitPrice, line.lineDiscount, shares[index] ?? 0),
  }));
}

/** La parte de una línea vendida que se deshace al devolver `units` de sus unidades. */
function reverse(line: Line, units: number): Line {
  const lineDiscount = Math.trunc((line.lineDiscount * units) / line.units);
  const ticketDiscount = Math.trunc((line.ticketDiscount * units) / line.units);
  const back = netOf(-units, line.unitPrice, -lineDiscount, -ticketDiscount);
  return {
    ...line,
    units: -units,
    lineDiscount: -lineDiscount,
    ticketDiscount: -ticketDiscount,
    net: back,
  };
}

/** Los documentos que nacen de una venta: la devolución, la nota de crédito y la corrección. */
function followUps(
  context: SalesContext,
  rng: Rng,
  channel: Channel,
  sale: SalesDocument,
  store: Store | null,
): SalesDocument[] {
  const { clock } = context;
  const sold = sale.lines.filter((line) => line.units > 0);
  const first = sold[0];
  if (first === undefined) return [];
  const documents: SalesDocument[] = [];
  const later = (kind: DocumentKind, suffix: string, lines: readonly Line[]): void => {
    const day = sale.businessDay + rng.int(1, MAX_RETURN_DAYS);
    if (store !== null && (!isOpen(store, day) || holidayOn(day)?.storesClosed === true)) return;
    const soldAt = pickInstant(clock, rng, day, channel.hours);
    documents.push({
      ...sale,
      id: `${sale.id}-${suffix}`,
      kind,
      soldAt,
      businessDay: day,
      localHour: clock.local(soldAt).hour,
      origin: sale.id,
      lines,
      loadedAt: soldAt + rng.int(...NORMAL_DELAY),
    });
  };
  if (channel.returns && rng.chance(RETURN_PER_MIL)) {
    const returned = rng.chance(400) ? sold : [first];
    later(
      "devolucion",
      "D",
      returned.map((line) => reverse(line, rng.int(1, line.units))),
    );
  }
  if (channel.creditNotes && rng.chance(CREDIT_NOTE_PER_MIL)) {
    const amount = -percentOf(first.net, rng.int(5, 25));
    later("nota_credito", "N", [
      { ...first, units: 0, lineDiscount: 0, ticketDiscount: 0, net: amount },
    ]);
  }
  if (rng.chance(CORRECTION_PER_MIL)) {
    // Una línea mal registrada que se anula días después, con la fecha del día ya cerrado.
    documents.push({
      ...sale,
      id: `${sale.id}-C`,
      kind: "correccion",
      origin: sale.id,
      lines: [reverse(first, first.units)],
      loadedAt: sale.loadedAt + rng.int(2, 12) * MINUTES_PER_DAY,
    });
  }
  return documents;
}

/**
 * Los documentos que salen de un canal (y de una tienda, en el canal con tienda) un día: sus
 * ventas y lo que después nazca de ellas, hayan llegado ya o no.
 */
export function salesPartition(
  context: SalesContext,
  channel: Channel,
  store: Store | null,
  day: number,
): SalesDocument[] {
  const { resolved, clock } = context;
  const { config } = resolved;
  if (store !== null && (!isOpen(store, day) || holidayOn(day)?.storesClosed === true)) return [];
  // A las empresas no se les vende en fin de semana.
  if (channel.id === 4 && weekday(day) >= 5) return [];
  const rng = rngFor(config.seed, "venta", channel.id, store?.id ?? 0, day);
  const count = ticketCount(context, rng, channel, day);
  // Una parte de los envíos se atrasa: desde una hora en adelante, la venta llega días después.
  const late = rng.chance(LATE_PARTITION_PER_MIL)
    ? {
        fromHour: rng.int(0, 17),
        arrives: clock.dayStart(day + 1 + rng.int(1, 6)) + rng.int(300, 600),
      }
    : null;
  const documents: SalesDocument[] = [];
  for (let sequence = 1; sequence <= count; sequence += 1) {
    const soldAt = pickInstant(clock, rng, day, channel.hours);
    const localHour = clock.local(soldAt).hour;
    const sale: SalesDocument = {
      id: `${channel.id}-${store?.id ?? 0}-${day}-${sequence}`,
      kind: "venta",
      channel: channel.id,
      store: store?.id ?? null,
      soldAt,
      businessDay: day,
      localHour,
      origin: null,
      customer: rng.chance(channel.hasStore ? 350 : 920) ? rng.int(1, config.size.customers) : null,
      employee:
        store !== null && rng.chance(970)
          ? employeeIdOf(store.id, rng.int(0, EMPLOYEES_PER_STORE - 1))
          : null,
      lines: sellLines(context, rng, channel),
      loadedAt:
        late !== null && localHour >= late.fromHour
          ? late.arrives + rng.int(0, 30)
          : soldAt + rng.int(...NORMAL_DELAY),
    };
    documents.push(sale, ...followUps(context, rng, channel, sale, store));
  }
  return documents;
}

/** Si un documento está en la fuente al corte. La venta de un día nunca llegó. */
export function isLoaded(resolved: ResolvedConfig, document: SalesDocument): boolean {
  return document.loadedAt <= resolved.cutoff && document.businessDay !== resolved.missingDay;
}

/** Toda la venta cargada al corte, por partes y siempre en el mismo orden. */
export function* salesDocuments(context: SalesContext): Generator<readonly SalesDocument[]> {
  const { firstDay, lastDay } = context.resolved;
  for (let day = firstDay; day <= lastDay; day += 1) {
    for (const channel of CHANNELS) {
      const places: readonly (Store | null)[] = channel.hasStore ? context.stores : [null];
      for (const store of places) {
        const loaded = salesPartition(context, channel, store, day).filter((document) =>
          isLoaded(context.resolved, document),
        );
        if (loaded.length > 0) yield loaded;
      }
    }
  }
}

/**
 * The known answers of sales abroad. The generator calculates them while it delivers the rows, and
 * anyone reading the same rows from a source can calculate them again here (`InternationalTally`)
 * and compare them with those of the manifest.
 *
 * The conversion rule: the amount in base currency of an order is its amount times the last
 * exchange rate of its currency with a date equal to or earlier than its local day, rounded to the
 * decimals of the base (half, away from zero, like SQL `round`). The order's currency is the noted
 * one or, if there is none, that of its branch, looked up by the code without spaces and in
 * uppercase.
 */
import { BASE_CURRENCY, currencyDecimals, RATE_DECIMALS } from "./international";
import { formatMoney } from "./money";
import { exact } from "./totals";

export interface CurrencyMeasures {
  readonly orders: number;
  readonly units: number;
  /** In the order's currency. */
  readonly amount: string;
  readonly baseAmount: string;
}

export interface MonthMeasures {
  readonly orders: number;
  readonly baseAmount: string;
}

export interface InternationalTotals {
  readonly orders: number;
  readonly units: number;
  readonly baseAmount: string;
  readonly byCurrency: Record<string, CurrencyMeasures>;
  /**
   * By the month of the local day, which is the right one, and by that of UTC, which gives
   * something else.
   */
  readonly byLocalMonth: Record<string, MonthMeasures>;
  readonly byUtcMonth: Record<string, MonthMeasures>;
  readonly ordersOnAnotherUtcDate: number;
  /** With the branch code written differently (lowercase or spaces). */
  readonly irregularSiteCodes: number;
  readonly unknownSite: number;
  readonly withoutCurrency: number;
  readonly withoutProduct: number;
  readonly unknownProduct: number;
}

/**
 * A row as a source delivers it: a number may arrive as text or as a number, and an instant in any
 * of the ISO forms. Each value is checked on using it.
 */
export type SourceRecord = Readonly<Record<string, unknown>>;

/** An exact decimal in units of `10^-decimals`. It rejects what does not fit without rounding. */
export function scaled(value: unknown, decimals: number): number {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value));
  const fraction = (match?.[3] ?? "").replace(/0+$/, "");
  if (!match || fraction.length > decimals) {
    throw new Error(`No es un importe de ${decimals} decimales: ${String(value)}`);
  }
  const total = exact(Number(match[2]) * 10 ** decimals + Number(fraction.padEnd(decimals, "0")));
  return match[1] === "-" && total !== 0 ? -total : total;
}

function text(value: unknown, column: string): string {
  if (typeof value !== "string" || value === "") throw new Error(`Falta "${column}"`);
  return value;
}

/** `amount × rate`, rounded away from zero to the decimals of the base. */
function convert(amount: number, rate: number, from: number, to: number): number {
  const product = BigInt(amount) * BigInt(rate) * 10n ** BigInt(to);
  const divisor = 10n ** BigInt(from + RATE_DECIMALS);
  const magnitude = product < 0n ? -product : product;
  const rounded = (magnitude * 2n + divisor) / (divisor * 2n);
  return exact(Number(product < 0n ? -rounded : rounded));
}

interface Sums {
  orders: number;
  units: number;
  amount: number;
  base: number;
}

function add(into: Map<string, Sums>, key: string, units: number, amount: number, base: number) {
  const sums = into.get(key) ?? { orders: 0, units: 0, amount: 0, base: 0 };
  sums.orders += 1;
  sums.units += units;
  sums.amount = exact(sums.amount + amount);
  sums.base = exact(sums.base + base);
  into.set(key, sums);
}

const sorted = <T>(sums: Map<string, Sums>, of: (key: string, value: Sums) => T) =>
  Object.fromEntries([...sums.keys()].sort().map((key) => [key, of(key, sums.get(key) as Sums)]));

/**
 * First the branches, the exchange rates and the products; then the orders, one by one. Memory does
 * not grow with the orders.
 */
export class InternationalTally {
  private readonly sites = new Map<string, string>();
  /** By currency, the rates in date order. */
  private readonly rates = new Map<string, { date: string; rate: number }[]>();
  private readonly products = new Set<string>();
  private readonly byCurrency = new Map<string, Sums>();
  private readonly byLocalMonth = new Map<string, Sums>();
  private readonly byUtcMonth = new Map<string, Sums>();
  private readonly counts = {
    ordersOnAnotherUtcDate: 0,
    irregularSiteCodes: 0,
    unknownSite: 0,
    withoutCurrency: 0,
    withoutProduct: 0,
    unknownProduct: 0,
  };

  constructor(private readonly baseDecimals: number) {}

  addSite(record: SourceRecord): void {
    this.sites.set(text(record.codigo, "codigo"), text(record.moneda, "moneda"));
  }

  addRate(record: SourceRecord): void {
    const currency = text(record.moneda, "moneda");
    const list = this.rates.get(currency) ?? [];
    this.rates.set(currency, list);
    const date = text(record.fecha, "fecha").slice(0, 10);
    const rate = scaled(record.por_unidad, RATE_DECIMALS);
    // They almost always arrive in order; a source that does not order leaves them in their place
    // all the same.
    let at = list.length;
    while (at > 0 && (list[at - 1]?.date ?? "") > date) at -= 1;
    list.splice(at, 0, { date, rate });
  }

  addProduct(record: SourceRecord): void {
    this.products.add(text(record.codigo, "codigo"));
  }

  private rateOn(currency: string, date: string): number {
    if (currency === BASE_CURRENCY) return 10 ** RATE_DECIMALS;
    const list = this.rates.get(currency) ?? [];
    let low = 0;
    let high = list.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((list[middle]?.date ?? "") <= date) low = middle + 1;
      else high = middle;
    }
    const found = list[low - 1];
    if (found === undefined) throw new Error(`No hay tipo de cambio de ${currency} para ${date}`);
    return found.rate;
  }

  addOrder(record: SourceRecord): void {
    const written = text(record.sucursal_codigo, "sucursal_codigo");
    const code = written.trim().toUpperCase();
    const siteCurrency = this.sites.get(code);
    if (siteCurrency === undefined) this.counts.unknownSite += 1;
    else if (written !== code) this.counts.irregularSiteCodes += 1;
    const noted = record.moneda;
    if (noted === null || noted === undefined || noted === "") this.counts.withoutCurrency += 1;
    const currency =
      typeof noted === "string" && noted !== "" ? noted : text(siteCurrency, "moneda");
    const product = record.producto_codigo;
    if (product === null || product === undefined || product === "") {
      this.counts.withoutProduct += 1;
    } else if (!this.products.has(String(product))) {
      this.counts.unknownProduct += 1;
    }
    const local = text(record.fecha_local, "fecha_local").slice(0, 10);
    const instant = new Date(text(record.vendido_en, "vendido_en")).toISOString();
    if (instant.slice(0, 10) !== local) this.counts.ordersOnAnotherUtcDate += 1;
    const decimals = currencyDecimals(currency, this.baseDecimals);
    const units = scaled(record.unidades, 0);
    const amount = scaled(record.importe, decimals);
    const base = convert(amount, this.rateOn(currency, local), decimals, this.baseDecimals);
    add(this.byCurrency, currency, units, amount, base);
    add(this.byLocalMonth, local.slice(0, 7), units, amount, base);
    add(this.byUtcMonth, instant.slice(0, 7), units, amount, base);
  }

  result(): InternationalTotals {
    const money = (value: number): string => formatMoney(value, this.baseDecimals);
    const all = [...this.byCurrency.values()];
    const month = (_: string, sums: Sums): MonthMeasures => ({
      orders: sums.orders,
      baseAmount: money(sums.base),
    });
    return {
      orders: all.reduce((sum, value) => sum + value.orders, 0),
      units: all.reduce((sum, value) => sum + value.units, 0),
      baseAmount: money(all.reduce((sum, value) => exact(sum + value.base), 0)),
      byCurrency: sorted(this.byCurrency, (currency, sums) => ({
        orders: sums.orders,
        units: sums.units,
        amount: formatMoney(sums.amount, currencyDecimals(currency, this.baseDecimals)),
        baseAmount: money(sums.base),
      })),
      byLocalMonth: sorted(this.byLocalMonth, month),
      byUtcMonth: sorted(this.byUtcMonth, month),
      ...this.counts,
    };
  }
}

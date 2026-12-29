/**
 * The totals the generator announces. They are added with integers over the same rows it delivers,
 * "as they stay loaded at the cutoff": with returns and credit notes as negatives and the
 * corrections that already arrived. Sales bring no repeated rows; traffic does, and that is why it
 * announces two figures.
 */
import type { InternationalTotals } from "./international-totals";
import { formatMoney } from "./money";

export interface SalesMeasures {
  readonly lines: number;
  readonly units: number;
  readonly net: string;
  readonly lineDiscount: string;
  readonly ticketDiscount: string;
}

interface Sums {
  lines: number;
  units: number;
  net: number;
  lineDiscount: number;
  ticketDiscount: number;
}

/** A sum that goes beyond exact integers is not announced: it stops. */
export function exact(value: number): number {
  if (!Number.isSafeInteger(value)) {
    throw new Error("Un total se pasó de los enteros exactos: usa un tamaño menor");
  }
  return value;
}

export interface SalesAmounts {
  readonly units: number;
  readonly net: number;
  readonly lineDiscount: number;
  readonly ticketDiscount: number;
}

/** Totals by a key (a month, a channel). The keys come from the calendar and the dimensions. */
export class SalesBreakdown {
  private readonly sums = new Map<string, Sums>();

  add(key: string, line: SalesAmounts): void {
    const sums = this.sums.get(key) ?? {
      lines: 0,
      units: 0,
      net: 0,
      lineDiscount: 0,
      ticketDiscount: 0,
    };
    sums.lines += 1;
    sums.units += line.units;
    sums.net = exact(sums.net + line.net);
    sums.lineDiscount = exact(sums.lineDiscount + line.lineDiscount);
    sums.ticketDiscount = exact(sums.ticketDiscount + line.ticketDiscount);
    this.sums.set(key, sums);
  }

  /** By key, in text order. */
  result(decimals: number): Record<string, SalesMeasures> {
    return Object.fromEntries(
      [...this.sums.keys()].sort().map((key) => {
        const sums = this.sums.get(key) as Sums;
        return [
          key,
          {
            lines: sums.lines,
            units: sums.units,
            net: formatMoney(sums.net, decimals),
            lineDiscount: formatMoney(sums.lineDiscount, decimals),
            ticketDiscount: formatMoney(sums.ticketDiscount, decimals),
          },
        ];
      }),
    );
  }
}

export interface Totals {
  readonly sales: {
    readonly documents: number;
    readonly all: SalesMeasures;
    readonly byKind: Record<string, SalesMeasures>;
    readonly byChannel: Record<string, SalesMeasures>;
    readonly byMonth: Record<string, SalesMeasures>;
    readonly byFiscalYear: Record<string, SalesMeasures>;
    readonly byBrand: Record<string, SalesMeasures>;
    /** The chain the store had on the day of the sale. Only sales with a store. */
    readonly byChain: Record<string, SalesMeasures>;
  };
  readonly traffic: { readonly visitsAsLoaded: number; readonly visits: number };
  readonly staffing: { readonly personHours: number };
  readonly inventory: { readonly stockUnits: number };
  readonly budgets: { readonly amount: string };
  readonly international: InternationalTotals;
}

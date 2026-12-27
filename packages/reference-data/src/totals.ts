/**
 * Los totales que el generador anuncia. Se suman con enteros sobre las mismas filas que entrega,
 * "como quedan cargadas al corte": con las devoluciones y las notas de crédito en negativo y las
 * correcciones que ya llegaron. La venta no trae filas repetidas; el tráfico sí, y por eso
 * anuncia dos cifras.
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

/** Una suma que se pasa de los enteros exactos no se anuncia: se detiene. */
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

/** Totales por una llave (un mes, un canal). Las llaves salen del calendario y las dimensiones. */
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

  /** Por llave, en orden de texto. */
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
    /** La cadena que la tienda tenía el día de la venta. Solo la venta con tienda. */
    readonly byChain: Record<string, SalesMeasures>;
  };
  readonly traffic: { readonly visitsAsLoaded: number; readonly visits: number };
  readonly staffing: { readonly personHours: number };
  readonly inventory: { readonly stockUnits: number };
  readonly budgets: { readonly amount: string };
  readonly international: InternationalTotals;
}

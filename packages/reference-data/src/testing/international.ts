/** For the tests: the answers of sales abroad, calculated from what was read. */
import {
  InternationalTally,
  type InternationalTotals,
  type SourceRecord,
} from "../international-totals";

export interface InternationalRecords {
  readonly sucursales_exterior: readonly SourceRecord[];
  readonly tipos_cambio: readonly SourceRecord[];
  readonly productos: readonly SourceRecord[];
  readonly pedidos_exterior: readonly SourceRecord[];
}

export function tallyOf(records: InternationalRecords, baseDecimals: number): InternationalTotals {
  const tally = new InternationalTally(baseDecimals);
  for (const record of records.sucursales_exterior) tally.addSite(record);
  for (const record of records.tipos_cambio) tally.addRate(record);
  for (const record of records.productos) tally.addProduct(record);
  for (const record of records.pedidos_exterior) tally.addOrder(record);
  return tally.result();
}

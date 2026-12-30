/** For the tests: the parts of the sales of a few scattered days, in all channels. */
import { type Config, resolveConfig } from "../config";
import { CHANNELS } from "../dimensions";
import { createContext as contextOf } from "../generate";
import { type SalesContext, type SalesDocument, salesPartition } from "../sales";

export const createContext = (config: Config): SalesContext => contextOf(resolveConfig(config));

export function runPartitions(context: SalesContext, days: readonly number[]): SalesDocument[] {
  return days.flatMap((day) =>
    CHANNELS.flatMap((channel) =>
      (channel.hasStore ? context.stores : [null]).flatMap((store) =>
        salesPartition(context, channel, store, day),
      ),
    ),
  );
}

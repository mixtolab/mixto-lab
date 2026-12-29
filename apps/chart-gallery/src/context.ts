import type { Datasets } from "./data";
import type { Language, Messages } from "./i18n";
import type { ChartTokens } from "./tokens";

export interface ChartContext {
  data: Datasets;
  messages: Messages;
  language: Language;
  /** `null` asks for the library's default style: no token is passed to it. */
  tokens: ChartTokens | null;
  /** Narrow screen: fewer ornaments. */
  compact: boolean;
}

/** What the layer needs from an already drawn chart, whatever the library. */
export interface Mounted {
  toPNG(): Promise<string>;
  toSVG(): Promise<string>;
  destroy(): void;
}

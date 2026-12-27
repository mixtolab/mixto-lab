import type { Datasets } from "./data";
import type { Language, Messages } from "./i18n";
import type { ChartTokens } from "./tokens";

export interface ChartContext {
  data: Datasets;
  messages: Messages;
  language: Language;
  /** `null` pide el estilo por defecto de la librería: no se le pasa ningún token. */
  tokens: ChartTokens | null;
  /** Pantalla angosta: menos adornos. */
  compact: boolean;
}

/** Lo que la capa necesita de un gráfico ya dibujado, sea cual sea la librería. */
export interface Mounted {
  toPNG(): Promise<string>;
  toSVG(): Promise<string>;
  destroy(): void;
}

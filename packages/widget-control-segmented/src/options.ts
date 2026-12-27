/**
 * Las opciones del control segmentado, leídas en el navegador sin Zod. `options.test.ts` comprueba
 * que dan lo mismo que el esquema de `index.ts`.
 */
import { flag, option } from "@mixto/widgets-kit/choices";

/** Los tipos de variable que escribe: siempre una sola opción. */
export const WRITES = ["choice", "text", "number", "field", "boolean"] as const;

/**
 * Cuántas opciones dibuja en su fila. Un control segmentado es para pocas: con más, el selector
 * con búsqueda; las que pasan no se dibujan y el control lo dice.
 */
export const SEGMENTS_MAX = 12;

export interface SegmentedOptions {
  readonly showLabel: boolean;
  /** Ofrecer «Todas» (nada elegido) primero. Una variable de campo no lo admite. */
  readonly allowAll: boolean;
}

export const DEFAULT_OPTIONS: SegmentedOptions = { showLabel: true, allowAll: true };

export function readOptions(options: unknown): SegmentedOptions {
  return {
    showLabel: flag(option(options, "showLabel"), DEFAULT_OPTIONS.showLabel),
    allowAll: flag(option(options, "allowAll"), DEFAULT_OPTIONS.allowAll),
  };
}

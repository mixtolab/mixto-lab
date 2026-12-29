/**
 * Las opciones del rango de fechas, leídas en el navegador sin Zod. `options.test.ts` comprueba
 * que dan lo mismo que el esquema de `index.ts`.
 */
import { zoneClock } from "@mixto/core";
import { flag, option } from "@mixto/widgets-kit/choices";
import { RANGE_SHORTCUTS, type RangeShortcut } from "@mixto/widgets-kit/control-text";

/** Los atajos de fábrica: los que más se piden en un tablero de ventas o de uso. */
export const DEFAULT_SHORTCUTS: readonly RangeShortcut[] = [
  "today",
  "last7",
  "last30",
  "thisMonth",
  "lastMonth",
  "thisYear",
];

export interface DateRangeOptions {
  /** Cuáles ofrece. Se muestran en el orden de `RANGE_SHORTCUTS`, cada uno una vez. */
  readonly shortcuts: readonly RangeShortcut[];
  /** Ofrecer «Otras fechas»: dos fechas a elección. */
  readonly custom: boolean;
  readonly showLabel: boolean;
}

export const DEFAULT_OPTIONS: DateRangeOptions = {
  shortcuts: DEFAULT_SHORTCUTS,
  custom: true,
  showLabel: true,
};

function shortcutsOf(value: unknown): readonly RangeShortcut[] {
  if (!Array.isArray(value) || value.length === 0) return DEFAULT_OPTIONS.shortcuts;
  const shortcuts = value.filter((item): item is RangeShortcut =>
    RANGE_SHORTCUTS.some((s) => s === item),
  );
  return shortcuts.length === value.length ? shortcuts : DEFAULT_OPTIONS.shortcuts;
}

export function readOptions(options: unknown): DateRangeOptions {
  return {
    shortcuts: shortcutsOf(option(options, "shortcuts")),
    custom: flag(option(options, "custom"), DEFAULT_OPTIONS.custom),
    showLabel: flag(option(options, "showLabel"), DEFAULT_OPTIONS.showLabel),
  };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * El rango fijo que arman dos fechas del navegador (`aaaa-mm-dd`), o `null` si falta una o la
 * primera va después de la segunda. Las fechas no tienen hora: no hay zona que aplicar.
 */
export function fixedRange(from: string, to: string) {
  if (!DAY.test(from) || !DAY.test(to) || from > to) return null;
  return { kind: "fixed", from, to } as const;
}

/**
 * Hoy en la zona del espacio (ADR 0187), como `aaaa-mm-dd`, para marcarlo en la hoja del mes. Si
 * la zona no es una que el navegador conozca, no se marca ningún día: mejor eso que marcar el de
 * otra zona.
 */
export function todayIn(timeZone: string | undefined, now: Date = new Date()): string | undefined {
  if (timeZone === undefined || Number.isNaN(now.getTime())) return undefined;
  try {
    const day = zoneClock(timeZone).dateAt(now.getTime());
    return DAY.test(day) ? day : undefined;
  } catch {
    return undefined;
  }
}

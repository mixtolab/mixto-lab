/**
 * Las opciones de las pestañas, leídas en el navegador sin Zod. `options.test.ts` comprueba que
 * dan lo mismo que el esquema de `index.ts`.
 */
import { flag, option } from "@mixto/widgets-kit/choices";

/** Cuántas pestañas y cuántos caracteres en su nombre. */
export const TABS_MAX = 20;
export const TAB_LABEL_MAX = 200;
/** Los tipos de variable donde puede anotar la pestaña abierta: su `id`, como texto. */
export const WRITES = ["text", "choice"] as const;

export interface TabOption {
  readonly id: string;
  readonly label: string;
}

export interface TabsOptions {
  readonly tabs: readonly TabOption[];
  readonly sticky: boolean;
}

export function readOptions(options: unknown): TabsOptions {
  const given = option(options, "tabs");
  const seen = new Set<string>();
  const tabs: TabOption[] = [];
  for (const tab of Array.isArray(given) ? given.slice(0, TABS_MAX) : []) {
    const id = option(tab, "id");
    const label = option(tab, "label");
    if (typeof id !== "string" || id.length === 0 || seen.has(id)) continue;
    if (typeof label !== "string" || label.length === 0) continue;
    seen.add(id);
    tabs.push({ id, label: label.slice(0, TAB_LABEL_MAX) });
  }
  return { tabs, sticky: flag(option(options, "sticky"), false) };
}

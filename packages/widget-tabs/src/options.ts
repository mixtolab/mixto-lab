/**
 * The tab options, read in the browser without Zod. `options.test.ts` checks that they give the
 * same as the schema of `index.ts`.
 */
import { flag, option } from "@mixto/widgets-kit/choices";

/** How many tabs and how many characters in their name. */
export const TABS_MAX = 20;
export const TAB_LABEL_MAX = 200;
/** The variable types where it can note the open tab: its `id`, as text. */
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

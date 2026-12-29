/**
 * The patterns that the options schema of a widget type can use (ADR 0157, «Cambios después de la
 * revisión»). It is a closed list: a `regex` with another pattern does not pass the contract
 * (`options_not_plain`, `detail: "pattern"`), because an author's regular expression can take hours
 * with a 30-character text, and there is no way to know which without trying it.
 *
 * It comes from what the F2 catalog asks for. Each pattern is measured with texts of 20,000
 * characters. Adding one later does not invalidate any frozen copy; removing it does, so it is
 * added with care: with its case, its measurement and its reason in the ADR.
 *
 * The Zod formats that the contract accepts do not go here and are not named here: their list is
 * `WIDGET_OPTION_FORMATS`, in `@mixto/widgets`. The library generates them, and the contract
 * compares them with those it builds itself.
 */
import { PAGE_NAME_PATTERN } from "./page-document";

export const WIDGET_OPTION_PATTERNS: Readonly<Record<string, RegExp>> = Object.freeze({
  /** A local name (`PAGE_NAME_PATTERN`): the `id` of a tab, a section or a panel. */
  name: PAGE_NAME_PATTERN,
});

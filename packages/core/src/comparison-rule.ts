/**
 * A named comparison rule, version 1 (F2 task 7, ADR 0162): what is saved per workspace and reused
 * on any page. The name does not go in the document: it is the key a page names it by
 * (`compare.against = { kind: "rule", name }`).
 *
 * There are two alignment rules, and whoever writes them defines both. The product does not ship
 * any ready-made.
 */
import { z } from "zod";
import { DATASET_COLUMN_NAME_MAX_LENGTH } from "./datasets";
import { defineDocument } from "./documents";
import { type Page, SHIFT_UNITS } from "./page-document";

/** How many rules a workspace keeps. On reaching it, creating another is rejected. */
export const COMPARISON_RULES_MAX = 500;
/** The most that can be shifted, in the chosen unit: the same as `shift` on a page. */
export const COMPARISON_SHIFT_MAX = 1000;

const columnName = z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH);
const datasetId = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

export const comparisonRuleV1Schema = z.strictObject({
  alignment: z.discriminatedUnion("kind", [
    /** So many days, weeks, months or years back. */
    z.strictObject({
      kind: z.literal("shift"),
      amount: z.number().int().min(1).max(COMPARISON_SHIFT_MAX),
      unit: z.enum(SHIFT_UNITS),
    }),
    /** A dataset of the workspace that says which date is compared with which. */
    z.strictObject({
      kind: z.literal("calendar"),
      datasetId,
      dateColumn: columnName,
      compareColumn: columnName,
    }),
  ]),
});

export type ComparisonRule = z.output<typeof comparisonRuleV1Schema>;
export type ComparisonAlignment = ComparisonRule["alignment"];
export type CalendarAlignmentRule = Extract<ComparisonAlignment, { kind: "calendar" }>;

export const comparisonRuleDocument = defineDocument({
  kind: "comparison-rule",
  versions: { 1: comparisonRuleV1Schema },
  current: comparisonRuleV1Schema,
  upgrades: {},
});

/**
 * The named rules that a page names: in a widget's comparison (the main one or one of `extra`) or
 * in the default value of a comparison variable. They are the only ones the page can use: a value
 * that arrives through the web address cannot add another.
 */
export function pageComparisonRuleNames(page: Pick<Page, "variables" | "widgets">): string[] {
  const names = new Set<string>();
  for (const variable of Object.values(page.variables)) {
    if (variable.type === "comparison" && variable.default?.kind === "rule") {
      names.add(variable.default.name);
    }
  }
  for (const widget of page.widgets) {
    const results = [widget.data, widget.modelData, ...Object.values(widget.data?.extra ?? {})];
    for (const result of results) {
      const against = result?.compare?.against;
      if (against?.kind === "rule") names.add(against.name);
    }
    const ofSets = widget.modelData?.setsPeriod?.against;
    if (ofSets?.kind === "rule") names.add(ofSets.name);
  }
  return [...names].sort();
}

/**
 * The datasets that a page uses: the ones it declares and the calendars of the rules it names. It
 * is the list that the reference check, publishing, the batch data route and the context for agents
 * look at. A rule that is not in `rules` adds nothing here: whoever checks references reports it
 * apart, with `pageComparisonRuleNames`.
 */
export function pageDatasetsInUse(
  page: Pick<Page, "datasets" | "variables" | "widgets">,
  rules: ReadonlyMap<string, ComparisonRule>,
): string[] {
  const ids = new Set(Object.values(page.datasets).map((dataset) => dataset.id));
  for (const name of pageComparisonRuleNames(page)) {
    const alignment = rules.get(name)?.alignment;
    if (alignment?.kind === "calendar") ids.add(alignment.datasetId);
  }
  return [...ids].sort();
}

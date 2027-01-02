/**
 * The joins the map of a model offers, by the rows that are found (ADR 0391). Only what is not joined
 * yet is asked about: once all of it is, nothing is read.
 */
import type { DataModel, DataModelRelation } from "@mixto/core/data-model";
import { type JoinProposals, TABLES_COMPARED } from "@/lib/bring/api";

export interface JoinQuestion {
  readonly key: string;
  readonly table: string;
  readonly datasetId: string;
  readonly among: readonly string[];
}

/** How many tables are asked about. */
const TABLES_ASKED = 6;
/** With a draw, how many are drawn for somebody to choose. */
const DRAWN = 2;

/** Each table with all those it can be reached from. */
function groupsOf(model: DataModel): ReadonlyMap<string, number> {
  const group = new Map(Object.keys(model.tables).map((name, at) => [name, at]));
  for (const { from, to } of Object.values(model.relations)) {
    const [kept, left] = [group.get(from), group.get(to)];
    if (kept === undefined || left === undefined) continue;
    for (const [name, at] of group) if (at === left) group.set(name, kept);
  }
  return group;
}

const datasetIn = (model: DataModel, table: string): string =>
  (model.tables[table]?.datasetId ?? "").toLowerCase();

/**
 * The tables that others look up and this one does not, being of those nobody looks up. To be together
 * is not enough for these: with two tables of facts that share the brands, one leads to the other, and
 * still the stores of one say nothing of the figures of the other.
 */
function notLookedUp(model: DataModel, table: string): ReadonlySet<string> {
  const relations = Object.values(model.relations);
  const lookups = new Set(relations.map(({ to }) => to));
  if (lookups.has(table) || !relations.some(({ from }) => from === table)) return new Set();
  const reached = new Set([table]);
  for (const one of reached) {
    for (const { from, to } of relations) if (from === one) reached.add(to);
  }
  return new Set([...lookups].filter((one) => !reached.has(one)));
}

/** The tables one could be joined with, without the calendar. */
function apartFrom(model: DataModel, table: string): readonly string[] {
  const group = groupsOf(model);
  const calendar = model.time?.calendar?.table;
  const missing = notLookedUp(model, table);
  return Object.keys(model.tables).filter(
    (one) =>
      one !== calendar &&
      (group.get(one) !== group.get(table) || missing.has(one)) &&
      datasetIn(model, one) !== datasetIn(model, table),
  );
}

/** What has to be counted to know how the tables of a model could be joined. */
export function joinQuestions(model: DataModel): readonly JoinQuestion[] {
  const group = groupsOf(model);
  const calendar = model.time?.calendar?.table;
  const sizes = new Map<number, number>();
  for (const at of group.values()) sizes.set(at, (sizes.get(at) ?? 0) + 1);
  const names = Object.keys(model.tables).filter((one) => one !== calendar);
  const sizeOf = (table: string) => sizes.get(group.get(table) ?? -1) ?? 0;
  const largest = Math.max(0, ...names.map(sizeOf));
  // Of what is already together, the others say how they join it.
  const main = names.find((one) => sizeOf(one) === largest);
  const isApart = (one: string) => main === undefined || group.get(one) !== group.get(main);
  const isShort = (one: string) => notLookedUp(model, one).size > 0;
  return [...names.filter(isApart), ...names.filter((one) => !isApart(one) && isShort(one))]
    .slice(0, TABLES_ASKED)
    .flatMap((table) => {
      const among = [...new Set(apartFrom(model, table).map((one) => datasetIn(model, one)))]
        .sort()
        .slice(0, TABLES_COMPARED);
      const datasetId = datasetIn(model, table);
      return among.length === 0
        ? []
        : [{ key: JSON.stringify([datasetId, among]), table, datasetId, among }];
    });
}

/**
 * The joins to offer with what was answered to those questions, or `null` while nothing better is
 * known than the names: it was not answered yet, counting costs and nobody asked for it, or nothing
 * was found and one was too large to compare.
 */
export function countedOffers(
  model: DataModel,
  questions: readonly JoinQuestion[],
  answers: ReadonlyMap<string, JoinProposals | null>,
): readonly DataModelRelation[] | null {
  const offers = new Map<string, DataModelRelation>();
  for (const { key, table } of questions) {
    const answer = answers.get(key);
    if (answer === undefined || answer === null || answer.costs) return null;
    if (answer.large && answer.proposals.length === 0) return null;
    const best = answer.best === null ? undefined : answer.proposals[answer.best];
    const drawn = best === undefined ? answer.proposals.slice(0, DRAWN) : [best];
    for (const { datasetId, own, other, one, fits } of drawn) {
      const found = apartFrom(model, table).find((name) => datasetIn(model, name) === datasetId);
      if (found === undefined || one === null || !fits) continue;
      const ends = [
        { table, column: own.name },
        { table: found, column: other.name },
      ] as const;
      const [from, to] = one === "other" ? ends : [ends[1], ends[0]];
      const pair = JSON.stringify([table, found].sort());
      if (offers.has(pair)) continue;
      offers.set(pair, {
        from: from.table,
        to: to.table,
        on: [{ from: from.column, to: to.column }],
        cardinality: "many_to_one",
        default: false,
      });
    }
  }
  return [...offers.values()];
}

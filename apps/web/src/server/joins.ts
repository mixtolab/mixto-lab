/**
 * With which table one joins, said by how many of its rows are found in the other (ADR 0391) and not
 * by what their columns are called. The names only settle a draw (`lib/joins/fit.ts`).
 *
 * It reads through the shape engine, so it counts the rows whoever asks can see, with their limits
 * and their trace in the history. What it costs is held down: what each column brings is already
 * kept (`datasetProfile`), only the likeliest pairs are counted, and of each one the values that
 * repeat the most. A source that charges for reading is not read until the person asks for it.
 */
import { type Actor, AppError, isAppError } from "@mixto/core";
import { dataModelDatasetIds } from "@mixto/core/data-model";
import { datasetSaved } from "@mixto/db";
import type { ShapeRequest } from "@mixto/query";
import { and, eq, isNotNull } from "drizzle-orm";
import {
  type Joinable,
  type JoinProposal,
  type JoinProposals,
  TABLES_COMPARED,
} from "@/lib/bring/api";
import type { DatasetProfile } from "@/lib/column-profile/profile";
import {
  type ColumnFacts,
  type Count,
  type CountedPair,
  fits,
  type JoinColumn,
  type JoinSide,
  type LikelyPair,
  likelyPairs,
  offered,
  proposed,
} from "@/lib/joins/fit";
import { areJoined } from "@/lib/model-map/changes";
import {
  countName,
  datasetProfile,
  type ReadTable,
  shapedFrom,
  tableProfile,
} from "./column-profile";
import {
  connectionsOf,
  type DataModelDeps,
  datasetsOf,
  publishedDataModel,
  seenDataModels,
} from "./data-models";
import { keptAnswer } from "./kept-answers";
import { listModelDatasets } from "./model-datasets";
import type { QueryRunDeps, QueryRunRequest } from "./query-run";
import { runShapedQuery } from "./query-shape";
import type { ShapeRunner } from "./shape-runner";
import { findSourceTable, type SourceTableDeps } from "./source-tables";

export interface JoinDeps {
  readonly models: DataModelDeps;
  readonly sources: SourceTableDeps;
  readonly runs: QueryRunDeps;
  /** `ShapedQueryRequest.runner`. */
  readonly runner?: ShapeRunner | undefined;
}

export interface JoinQuestion {
  readonly workspaceId: string;
  readonly table: Joinable;
  readonly modelId?: string | null | undefined;
  readonly only?:
    | {
        readonly datasetId: string;
        readonly columns?: { readonly own: string; readonly other: string } | undefined;
      }
    | undefined;
  readonly among?: readonly string[] | undefined;
  readonly asked: boolean;
  readonly signal?: AbortSignal | undefined;
}

/** How many pairs are counted. */
const PAIRS_COUNTED = 6;
/** How many different values of a column are looked for in the other table, the most repeated first. */
const VALUES_LOOKED = 1000;
/**
 * How long each reading has when nobody asked for it: it is a suggestion, and nobody waits a minute for
 * one. What is asked for has the time of any other query.
 */
const READING_MS = 15_000;
/** Of each source, a few at a time: the charts of the page are also asking. */
const AT_ONCE = 3;

/** The one the question is about. */
const OWN = "own";

interface Table extends JoinSide {
  readonly read: ReadTable;
}

const columnsFor = (
  columns: readonly { name: string; label?: string | null; type: JoinColumn["type"] }[],
): JoinColumn[] => columns.map(({ name, label = null, type }) => ({ name, label, type }));

function factsOf(profile: DatasetProfile | null): ReadonlyMap<string, ColumnFacts> | null {
  if (profile === null || profile.kind !== "ready") return null;
  return new Map(
    profile.columns.map(({ name, filled, distinct, range }) => {
      const [from, to] = [Number(range?.from), Number(range?.to)];
      const known = Number.isFinite(from) && Number.isFinite(to) && range !== undefined;
      return [name, { filled, distinct, ...(known ? { range: { from, to } } : {}) }] as const;
    }),
  );
}

const reasonOf = (error: unknown): unknown => (isAppError(error) ? error.details.reason : null);
/** What makes a suggestion impossible and nothing else: the source did not answer, or too much was asked. */
const isOfOneReading = (error: unknown): boolean =>
  isAppError(error) &&
  ["source_error", "validation_failed", "rate_limited", "conflict"].includes(error.code);

async function eachOf<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const done: R[] = [];
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const at = next;
      next += 1;
      const item = items[at];
      if (item !== undefined) done[at] = await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, lane));
  return done;
}

/** What a question reads with, and whether something was left because it costs or is large. */
class Readings {
  costs = false;
  large = false;
  constructor(
    private readonly deps: JoinDeps,
    private readonly actor: Actor,
    private readonly question: JoinQuestion,
  ) {}

  private get reading() {
    const { signal, asked } = this.question;
    const { timeoutMs } = this.deps.runs.limits;
    return {
      limits: {
        timeoutMs: asked ? timeoutMs : Math.min(timeoutMs, READING_MS),
      } satisfies QueryRunRequest["limits"],
      ...(signal === undefined ? {} : { signal }),
      ...(this.deps.runner === undefined ? {} : { runner: this.deps.runner }),
    };
  }

  /** `null` if it could not be: one table that is not read does not leave the others without an answer. */
  private async tried<T>(work: () => Promise<T>): Promise<T | null> {
    try {
      return await work();
    } catch (error) {
      if (reasonOf(error) === "nothing_kept") this.costs = true;
      else if (reasonOf(error) === "cancelled" || !isOfOneReading(error)) throw error;
      else {
        // What was not counted is not the same as what is not found: whoever looks is offered to ask for it.
        if (!this.question.asked) this.large = true;
        this.deps.runs.logger.warn("joins.not_counted", { error });
      }
      return null;
    }
  }

  async facts(read: ReadTable): Promise<ReadonlyMap<string, ColumnFacts> | null> {
    const { workspaceId, asked } = this.question;
    const { runs } = this.deps;
    return this.tried(async () => {
      const profile =
        read.kind === "dataset"
          ? await datasetProfile(runs, this.actor, workspaceId, {
              datasetId: read.datasetId,
              asked,
              ...this.reading,
            })
          : await tableProfile(runs, this.actor, workspaceId, read, { asked, ...this.reading });
      // Only its names are known, and they may say nothing: whoever looks has to know it was left.
      if (profile.kind === "large" && !asked) this.large = true;
      return factsOf(profile);
    });
  }

  /** Whether each value of a column is once, when what its table brings is not known. */
  async tellsRows(table: Table, column: string): Promise<boolean | null> {
    const known = table.facts?.get(column);
    if (known !== undefined) return known.filled > 0 && known.distinct === known.filled;
    const found = await this.ask(table, "unique", {
      shape: {
        measures: [
          { name: "filled", agg: "count", field: column },
          { name: "distinct", agg: "count_distinct", field: column },
        ],
      },
      slots: { all: ["filled", "distinct"] },
    });
    if (found === null) return null;
    const [filled, distinct] = (found[0] ?? []).map(Number);
    return filled !== undefined && filled > 0 && filled === distinct;
  }

  private async ask(table: Table, name: string, shape: ShapeRequest) {
    const { workspaceId, asked } = this.question;
    return this.tried(async () => {
      const answer = await runShapedQuery(this.deps.runs, this.actor, workspaceId, {
        ...shapedFrom(table.read),
        results: new Map([[name, shape]]),
        variables: {},
        unasked: !asked,
        ...this.reading,
      });
      const outcome = answer.results.get(name);
      if (outcome?.ok === true) return outcome.result.rows;
      if (outcome !== undefined) throw outcome.error;
      return [];
    });
  }

  /** How many rows of one side are found in the other; `null` if it could not be counted. */
  async count(
    many: Table,
    from: string,
    one: Table,
    to: string,
  ): Promise<(Count & { whole: boolean }) | null> {
    const [grouped, looking] = [countName(many.columns), countName(one.columns)];
    const calculate = async () => {
      const groups = await this.ask(many, "groups", {
        shape: {
          groupBy: [from],
          measures: [{ name: grouped, agg: "count_rows" }],
          sort: [{ field: grouped, direction: "desc" }],
          limit: { count: VALUES_LOOKED + 1, rest: false },
        },
        slots: { all: [from, grouped] },
      });
      if (groups === null) return null;
      const looked = groups.slice(0, VALUES_LOOKED);
      const reviewed = looked.reduce((all, [, rows]) => all + Number(rows), 0);
      const values = looked.flatMap(([value]) =>
        typeof value === "string" || typeof value === "number" ? [value] : [],
      );
      const found =
        values.length === 0
          ? []
          : await this.ask(one, "found", {
              shape: {
                groupBy: [to],
                filters: [{ field: to, op: "in", value: { kind: "value", value: values } }],
                // Only whether it is there matters.
                measures: [{ name: looking, agg: "count_rows" }],
              },
              slots: { all: [to, looking] },
            });
      if (found === null) return null;
      const there = new Set(found.map(([value]) => String(value)));
      const matched = looked.reduce(
        (all, [value, rows]) =>
          all + (value !== null && there.has(String(value)) ? Number(rows) : 0),
        0,
      );
      return { reviewed, matched, whole: groups.length <= VALUES_LOOKED };
    };
    const [a, b] = [many.read, one.read];
    // Of what is not in the workspace yet nothing is kept: it may never be.
    if (a.kind !== "dataset" || b.kind !== "dataset") return calculate();
    const { workspaceId, signal } = this.question;
    const { value } = await keptAnswer(this.deps.runs, this.actor, workspaceId, {
      datasets: [a, b].map(({ datasetId }) => ({ datasetId, params: {} })),
      question: ["join/v1", from, to],
      calculate: async () => (await calculate()) ?? NOT_COUNTED,
      read: countIn,
      enough: (kept) => kept !== NOT_COUNTED,
      signal,
    });
    return value.reviewed < 0 ? null : value;
  }
}

type Kept = Count & { whole: boolean };
const NOT_COUNTED: Kept = { reviewed: -1, matched: 0, whole: false };

function countIn(kept: unknown): Kept | null {
  const { reviewed, matched, whole } = (kept ?? {}) as Partial<Kept>;
  return typeof reviewed === "number" &&
    reviewed >= 0 &&
    typeof matched === "number" &&
    typeof whole === "boolean"
    ? { reviewed, matched, whole }
    : null;
}

export async function joinProposals(
  deps: JoinDeps,
  actor: Actor,
  question: JoinQuestion,
): Promise<JoinProposals> {
  const { workspaceId, table, modelId = null, only } = question;
  const [usable, models, own] = await Promise.all([
    listModelDatasets(deps.models, actor, workspaceId),
    seenDataModels(deps.models, actor, workspaceId),
    "datasetId" in table ? null : findSourceTable(deps.sources, actor, { workspaceId, ...table }),
  ]);
  const ownId = "datasetId" in table ? table.datasetId.toLowerCase() : null;
  const mine = usable.find((one) => one.id === ownId);
  if (own === null && mine === undefined) {
    throw new AppError("not_found", "The table cannot be joined", {
      details: { reason: "not_joinable" },
    });
  }
  const ownColumns = columnsFor(own?.columns ?? mine?.columns ?? []);
  const live = models.flatMap(({ id, name, published, document }) =>
    published === null || document === null
      ? []
      : [
          {
            id,
            name,
            document,
            reads: new Set(dataModelDatasetIds(document).map((one) => one.toLowerCase())),
          },
        ],
  );
  // The model that is being worked with goes first; the rest, in the order they are listed.
  const places = [...live].sort((a, b) => Number(b.id === modelId) - Number(a.id === modelId));
  const tablesOf = (document: (typeof live)[number]["document"], id: string) =>
    Object.entries(document.tables).flatMap(([name, one]) =>
      one.datasetId.toLowerCase() === id ? [name] : [],
    );
  const isJoined = (id: string): boolean =>
    ownId !== null &&
    live.some(
      ({ document, reads }) =>
        reads.has(ownId) &&
        reads.has(id) &&
        tablesOf(document, ownId).some((a) =>
          tablesOf(document, id).some((b) => areJoined(document, a, b)),
        ),
    );
  /** Where the two end up: in a model that has one of them, or in a new one. */
  const intoOf = (id: string): JoinProposal["into"] => {
    const place =
      places.find((one) => one.reads.has(id)) ??
      (ownId === null ? undefined : places.find((one) => one.reads.has(ownId)));
    return place === undefined
      ? { kind: "new" }
      : { kind: "model", id: place.id, name: place.name };
  };

  const others = usable
    .filter((one) => one.id !== ownId)
    .map((one) => ({
      datasetId: one.id,
      name: one.name,
      joined: isJoined(one.id),
      columns: columnsFor(one.columns).map((column) => ({ ...column })),
    }));
  const inSight = places.find((one) => one.id === modelId)?.reads;
  const among = question.among && new Set(question.among.map((one) => one.toLowerCase()));
  const compared = among
    ? others.filter((one) => among.has(one.datasetId))
    : only === undefined
      ? others
          .filter((one) => !one.joined)
          .sort(
            (a, b) =>
              Number(inSight?.has(b.datasetId) ?? false) -
              Number(inSight?.has(a.datasetId) ?? false),
          )
          .slice(0, TABLES_COMPARED)
      : others.filter((one) => one.datasetId === only.datasetId.toLowerCase() && !one.joined);

  const readings = new Readings(deps, actor, question);
  const sides =
    compared.length === 0
      ? []
      : await eachOf(
          [
            {
              id: OWN,
              name: own?.name ?? mine?.name ?? "",
              columns: ownColumns,
              read: readOf(table, own?.text),
            },
            ...compared.map(({ datasetId, name, columns }) => ({
              id: datasetId,
              name,
              columns,
              read: { kind: "dataset" as const, datasetId },
            })),
          ],
          async (one): Promise<Table> => ({ ...one, facts: await readings.facts(one.read) }),
        );
  const byId = new Map(sides.map((one) => [one.id, one]));
  const ownSide = byId.get(OWN);
  const counted =
    ownSide === undefined
      ? []
      : await countedPairs(readings, ownSide, sides.slice(1), byId, only?.columns);

  const ranked = only?.columns === undefined ? offered(counted) : counted;
  const best = only?.columns === undefined ? proposed(counted) : null;
  const saved = await savedDatasets(deps, workspaceId);
  const nameOf = new Map(usable.map((one) => [one.id, one.name]));
  const coming = "connectionId" in table ? table.connectionId : null;
  const copiesOf = async (ids: readonly string[]): Promise<JoinProposal["copies"]> => {
    const found = await withoutCopy(deps, workspaceId, saved, [...new Set(ids)], coming);
    return [
      ...(found.apart && own !== null ? [{ datasetId: null, name: own.name }] : []),
      ...found.datasetIds.map((id) => ({ datasetId: id, name: nameOf.get(id) ?? "" })),
    ];
  };
  const labelOf = (side: string, name: string) =>
    byId.get(side)?.columns.find((one) => one.name === name)?.label ?? null;
  const proposals = await Promise.all(
    ranked.map(async (pair): Promise<JoinProposal> => {
      const mineIsMany = pair.many.side === OWN;
      const [ownEnd, otherEnd] = mineIsMany ? [pair.many, pair.one] : [pair.one, pair.many];
      const into = intoOf(otherEnd.side);
      const reads = into.kind === "model" ? live.find((one) => one.id === into.id)?.reads : null;
      return {
        datasetId: otherEnd.side,
        name: byId.get(otherEnd.side)?.name ?? "",
        own: { name: ownEnd.column, label: labelOf(OWN, ownEnd.column) },
        other: { name: otherEnd.column, label: labelOf(otherEnd.side, otherEnd.column) },
        one: pair.unique ? (mineIsMany ? "other" : "own") : null,
        reviewed: pair.reviewed,
        matched: pair.matched,
        whole: pair.whole,
        fits: fits(pair),
        into,
        copies: await copiesOf([
          ...(ownId === null ? [] : [ownId]),
          otherEnd.side,
          ...(reads ?? []),
        ]),
      };
    }),
  );
  return {
    proposals,
    best: best === null ? null : ranked.indexOf(best),
    costs: readings.costs,
    large: readings.large,
    others,
    columns: ownColumns.map((column) => ({ ...column })),
  };
}

const readOf = (table: Joinable, text: string | undefined): ReadTable =>
  "datasetId" in table
    ? { kind: "dataset", datasetId: table.datasetId.toLowerCase() }
    : { kind: "loose", connectionId: table.connectionId, text: text ?? "" };

type Counted = CountedPair & { readonly whole: boolean; readonly unique: boolean };

async function countedPairs(
  readings: Readings,
  own: Table,
  others: readonly Table[],
  byId: ReadonlyMap<string, Table>,
  chosen: { readonly own: string; readonly other: string } | undefined,
): Promise<Counted[]> {
  const [other] = others;
  const pairs: LikelyPair[] =
    chosen === undefined || other === undefined
      ? likelyPairs(own, others).slice(0, PAIRS_COUNTED)
      : [await chosenPair(readings, own, other, chosen)];
  const counted = await eachOf(pairs, async (pair): Promise<Counted | null> => {
    const [many, one] = [byId.get(pair.many.side), byId.get(pair.one.side)];
    if (many === undefined || one === undefined) return null;
    const unique = await readings.tellsRows(one, pair.one.column);
    // Without the two that were chosen by hand, one that would count rows twice is not offered.
    if (unique === null || (!unique && chosen === undefined)) return null;
    const count = await readings.count(many, pair.many.column, one, pair.one.column);
    return count === null ? null : { ...pair, ...count, unique };
  });
  return counted.filter((one) => one !== null);
}

/** Of the two columns somebody chose, the one that is looked up is the one where each value is once. */
async function chosenPair(
  readings: Readings,
  own: Table,
  other: Table,
  columns: { readonly own: string; readonly other: string },
): Promise<LikelyPair> {
  const mine = { side: own.id, column: columns.own };
  const theirs = { side: other.id, column: columns.other };
  const known =
    own.columns.some((one) => one.name === mine.column) &&
    other.columns.some((one) => one.name === theirs.column);
  if (!known) {
    throw new AppError("validation_failed", "Invalid field: columns", {
      details: { reason: "invalid_field", field: "columns", problem: "unknown_column" },
    });
  }
  const turned =
    (await readings.tellsRows(other, theirs.column)) !== true &&
    (await readings.tellsRows(own, mine.column)) === true;
  const [many, one] = turned ? [theirs, mine] : [mine, theirs];
  return { many, one, named: 2, telling: true };
}

/** The datasets that are read from a copy. */
async function savedDatasets({ models }: Pick<JoinDeps, "models">, workspaceId: string) {
  const rows = await models.db
    .select({ id: datasetSaved.datasetId })
    .from(datasetSaved)
    .where(
      and(
        eq(datasetSaved.workspaceId, workspaceId),
        eq(datasetSaved.enabled, true),
        isNotNull(datasetSaved.copyId),
      ),
    );
  return new Set(rows.map((one) => one.id));
}

/**
 * Which tables have to keep a copy so that they can be read together: those of one source are read
 * in it, and those of several only in the store, where the copies are (ADR 0272). `coming` is the
 * source of a table that is not in the workspace yet, which needs one as well.
 */
async function withoutCopy(
  { models }: Pick<JoinDeps, "models">,
  workspaceId: string,
  saved: ReadonlySet<string>,
  datasetIds: readonly string[],
  coming: string | null,
): Promise<{ readonly apart: boolean; readonly datasetIds: string[] }> {
  const rows = [...(await datasetsOf(models.db, workspaceId, datasetIds)).values()];
  const places = await Promise.all(
    rows.map(async (row) => (await connectionsOf(models.db, workspaceId, row)) ?? []),
  );
  const apart = new Set([...places.flat(), ...(coming === null ? [] : [coming])]).size > 1;
  return {
    apart,
    datasetIds: apart ? rows.flatMap(({ id }) => (saved.has(id) ? [] : [id])) : [],
  };
}

/** Those that would need a copy if they went in that model, or in one of their own. */
export async function tablesWithoutCopy(
  deps: Pick<JoinDeps, "models">,
  workspaceId: string,
  {
    datasetIds,
    modelId,
  }: { readonly datasetIds: readonly string[]; readonly modelId: string | null },
): Promise<string[]> {
  const found =
    modelId === null ? null : await publishedDataModel(deps.models.db, { workspaceId, modelId });
  const all = [...new Set([...datasetIds, ...(found ? dataModelDatasetIds(found.model) : [])])];
  const saved = await savedDatasets(deps, workspaceId);
  return (await withoutCopy(deps, workspaceId, saved, all, null)).datasetIds;
}

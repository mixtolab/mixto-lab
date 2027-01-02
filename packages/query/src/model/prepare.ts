/**
 * What is checked before writing any query (ADR 0237): the question, the model against its
 * datasets, and what the access policies say of each table for whoever asks.
 */
import {
  type AccessDecision,
  type ColumnClass,
  type DatasetColumn,
  decideAccess,
} from "@mixto/core";
import {
  checkDataModelDatasets,
  type DataModel,
  type DataModelDateKind,
  type DataModelPath,
  type DataModelQuestion,
  type DataModelTable,
  dataModelDateKinds,
  type ModelFormulaKinds,
  validateDataModelQuestion,
  withOwnColumns,
} from "@mixto/core/data-model";
import { accessOverCalculated, dividingColumns } from "@mixto/core/formula";
import { openAccessGate } from "../access";
import { modelError, questionError } from "./errors";
import { type LookedBack, lookBack } from "./look-back";
import { questionRoutes } from "./routes";
import type { ModelDataset, ModelEngineInput } from "./types";

export interface PreparedTable {
  readonly name: string;
  readonly definition: DataModelTable;
  /** `null` if the dataset did not arrive: nothing that depends on it is delivered. */
  readonly dataset: ModelDataset | null;
  readonly columns: ReadonlyMap<string, DatasetColumn>;
  /** The calculated ones whose figure comes out of a division (ADR 0520). */
  readonly dividing: ReadonlySet<string>;
  /** The access decision of whoever asks over its dataset (ADR 0032). */
  readonly decision: AccessDecision | null;
  /** The dataset no longer matches what the model uses of this table. */
  readonly broken: boolean;
}

export interface Prepared {
  readonly input: ModelEngineInput;
  /** With the columns the question brings (ADR 0368). */
  readonly model: DataModel;
  /** If it looks back (ADR 0457), with the earlier days in its filters. */
  readonly question: DataModelQuestion;
  /** The days that were asked for and since when it looks, if it also looks before them. */
  readonly before: LookedBack["before"] | null;
  readonly tables: ReadonlyMap<string, PreparedTable>;
  readonly brokenRelations: ReadonlySet<string>;
  readonly brokenMeasures: ReadonlySet<string>;
  readonly brokenDimensions: ReadonlySet<string>;
  /** Those whose column to go by is no longer there, or no longer works for that. */
  readonly unorderedDimensions: ReadonlySet<string>;
  readonly brokenCalendar: boolean;
  readonly brokenRates: boolean;
  /** The user attributes some row policy of the model uses. */
  readonly attributes: readonly string[];
  /** Some dataset of the model has a policy: the source message is not delivered. */
  readonly governed: boolean;
  /** The path between two tables for this question. */
  readonly route: (from: string, to: string) => DataModelPath;
  /** Of each sound measure by formula, what each part is. */
  readonly formulas: ModelFormulaKinds;
  /** How the model declares a `datetime` column. */
  readonly dateKind: (table: string, column: string) => DataModelDateKind | undefined;
  /** The class of a column on cutting or filtering: the strictest of those a relationship joins. */
  readonly classOf: (table: string, column: string) => ColumnClass;
}

/** The class the dataset of the table gives a column, for whoever asks. */
export function ownClass(table: PreparedTable | undefined, column: string): ColumnClass {
  if (table?.decision?.hidden.includes(column) === true) return "hidden";
  if (table?.decision?.masked.includes(column) === true) return "sensitive";
  return "normal";
}

const STRICTNESS: Readonly<Record<ColumnClass, number>> = { normal: 0, sensitive: 1, hidden: 2 };

/**
 * The columns a relationship joins are the same key: on cutting or filtering by one, the strictest
 * class of all holds (ADR 0225, permissions 6).
 */
function joinedClasses(model: DataModel, tables: ReadonlyMap<string, PreparedTable>) {
  const parent = new Map<string, string>();
  const key = (table: string, column: string) => JSON.stringify([table, column]);
  const find = (at: string): string => {
    const next = parent.get(at);
    if (next === undefined) return at;
    const root = find(next);
    parent.set(at, root);
    return root;
  };
  for (const relation of Object.values(model.relations)) {
    for (const pair of relation.on) {
      const a = find(key(relation.from, pair.from));
      const b = find(key(relation.to, pair.to));
      if (a !== b) parent.set(a, b);
    }
  }
  const strictest = new Map<string, ColumnClass>();
  const note = (table: string, column: string) => {
    const root = find(key(table, column));
    const own = ownClass(tables.get(table), column);
    if (STRICTNESS[own] > STRICTNESS[strictest.get(root) ?? "normal"]) strictest.set(root, own);
  };
  for (const relation of Object.values(model.relations)) {
    for (const pair of relation.on) {
      note(relation.from, pair.from);
      note(relation.to, pair.to);
    }
  }
  return (table: string, column: string): ColumnClass => {
    const joined = strictest.get(find(key(table, column))) ?? "normal";
    const own = ownClass(tables.get(table), column);
    return STRICTNESS[joined] > STRICTNESS[own] ? joined : own;
  };
}

/** What whoever asks receives from a dataset closed to them: no row. */
const CLOSED: AccessDecision = {
  rows: { kind: "none" },
  masked: [],
  hidden: [],
  required: [],
  compared: [],
};

/** The piece of the document a problem's path points to: `/relations/x/on/0`. */
function pieceOf(path: string): [string, string] {
  const [, kind = "", name = ""] = path.split("/");
  return [kind, name.replaceAll("~1", "/").replaceAll("~0", "~")];
}

/**
 * `moments`: the dates of the question whose values turned out to bring their zone (ADR 0368), by
 * `ownDateKey`.
 */
export function prepare(
  input: ModelEngineInput,
  moments: ReadonlySet<string> = new Set(),
): Prepared {
  const { datasets, subject } = input;
  const read = validateDataModelQuestion(input.question, input.model);
  if (!read.ok) {
    const unknown = read.problems.find((problem) => problem.reason === "unknown_name");
    if (unknown !== undefined) throw modelError("unknown_name", { name: unknown.params.name });
    const [first] = read.problems;
    throw questionError(first?.reason ?? "invalid_question", { problems: [...read.problems] });
  }
  // With the columns the question brings: from here on they are measures and cuts like the others.
  const model = withOwnColumns(input.model, read.question.columns, moments);
  const looked = lookBack(model, read.question);
  const question = looked?.question ?? read.question;

  const definitions = new Map(
    Object.values(model.tables).flatMap((table) => {
      const dataset = datasets.get(table.datasetId);
      return dataset === undefined ? [] : [[table.datasetId, dataset.definition] as const];
    }),
  );
  const broken = {
    tables: new Set<string>(),
    relations: new Set<string>(),
    measures: new Set<string>(),
    dimensions: new Set<string>(),
  };
  const unordered = new Set<string>();
  let brokenCalendar = false;
  let brokenRates = false;
  const checked = checkDataModelDatasets(model, definitions, input.workspace.currency);
  for (const problem of checked.problems) {
    const [kind, name] = pieceOf(problem.path);
    if (kind === "time") brokenCalendar = true;
    else if (kind === "rates") brokenRates = true;
    else if (kind === "tables" || kind === "relations" || kind === "measures") {
      broken[kind].add(name);
    } else if (kind === "dimensions") {
      // Without the column it goes by, a cut goes by its own values: its figures are the same.
      if (problem.path.endsWith("/orderBy")) unordered.add(name);
      else broken.dimensions.add(name);
    }
  }

  const tables = new Map<string, PreparedTable>();
  const attributes = new Set<string>();
  let governed = false;
  for (const [name, definition] of Object.entries(model.tables)) {
    const dataset = datasets.get(definition.datasetId) ?? null;
    const policy = dataset?.policy;
    for (const rule of policy?.rows ?? []) attributes.add(rule.attribute);
    const closed = dataset?.closed === true;
    if (closed || (policy !== undefined && (policy.rows.length > 0 || policy.columns.length > 0))) {
      governed = true;
    }
    tables.set(name, {
      name,
      definition,
      dataset,
      columns: new Map(dataset?.definition.columns.map((column) => [column.name, column])),
      dividing: dividingColumns(dataset?.definition.columns ?? []),
      decision: closed
        ? CLOSED
        : policy === undefined
          ? null
          : accessOverCalculated(decideAccess(policy, subject), dataset?.definition.columns ?? []),
      broken: broken.tables.has(name) || dataset === null,
    });
  }

  return {
    input,
    model,
    question,
    before: looked?.before ?? null,
    tables,
    brokenRelations: broken.relations,
    brokenMeasures: broken.measures,
    brokenDimensions: broken.dimensions,
    unorderedDimensions: unordered,
    brokenCalendar,
    brokenRates,
    attributes: [...attributes].sort(),
    governed,
    route: questionRoutes(model, question.relations),
    formulas: checked.formulas,
    dateKind: dataModelDateKinds(model),
    classOf: joinedClasses(model, tables),
  };
}

/** The dataset policy has to be able to be applied whole, or nothing is delivered (ADR 0032). */
export function checkPolicy(table: PreparedTable): void {
  if (table.decision === null || table.dataset === null) return;
  openAccessGate(table.decision, table.dataset.definition.columns);
}

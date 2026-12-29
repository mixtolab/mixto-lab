/**
 * Lo que se revisa antes de escribir ninguna consulta (ADR 0237): la pregunta, el modelo contra
 * sus datasets, y lo que las políticas de acceso dicen de cada tabla para quien pide.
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
} from "@mixto/core/data-model";
import { openAccessGate } from "../access";
import { modelError, questionError } from "./errors";
import { questionRoutes } from "./routes";
import type { ModelDataset, ModelEngineInput } from "./types";

export interface PreparedTable {
  readonly name: string;
  readonly definition: DataModelTable;
  /** `null` si el dataset no llegó: nada que dependa de él se entrega. */
  readonly dataset: ModelDataset | null;
  readonly columns: ReadonlyMap<string, DatasetColumn>;
  /** La decisión de acceso de quien pide sobre su dataset (ADR 0032). */
  readonly decision: AccessDecision | null;
  /** El dataset ya no calza con lo que el modelo usa de esta tabla. */
  readonly broken: boolean;
}

export interface Prepared {
  readonly input: ModelEngineInput;
  readonly model: DataModel;
  readonly question: DataModelQuestion;
  readonly tables: ReadonlyMap<string, PreparedTable>;
  readonly brokenRelations: ReadonlySet<string>;
  readonly brokenMeasures: ReadonlySet<string>;
  readonly brokenDimensions: ReadonlySet<string>;
  readonly brokenCalendar: boolean;
  readonly brokenRates: boolean;
  /** Los atributos de usuario que usa alguna política de fila del modelo. */
  readonly attributes: readonly string[];
  /** Algún dataset del modelo tiene política: el mensaje de la fuente no se entrega. */
  readonly governed: boolean;
  /** El camino entre dos tablas para esta pregunta. */
  readonly route: (from: string, to: string) => DataModelPath;
  /** De cada medida por fórmula sana, qué es cada parte. */
  readonly formulas: ModelFormulaKinds;
  /** Cómo declara el modelo una columna `datetime`. */
  readonly dateKind: (table: string, column: string) => DataModelDateKind | undefined;
  /** La clase de una columna al cortar o filtrar: la más estricta de las que une una relación. */
  readonly classOf: (table: string, column: string) => ColumnClass;
}

/** La clase que el dataset de la tabla le da a una columna, para quien pide. */
export function ownClass(table: PreparedTable | undefined, column: string): ColumnClass {
  if (table?.decision?.hidden.includes(column) === true) return "hidden";
  if (table?.decision?.masked.includes(column) === true) return "sensitive";
  return "normal";
}

const STRICTNESS: Readonly<Record<ColumnClass, number>> = { normal: 0, sensitive: 1, hidden: 2 };

/**
 * Las columnas que una relación une son la misma llave: al cortar o filtrar por una, vale la
 * clase más estricta de todas (ADR 0225, permisos 6).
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

/** Lo que recibe quien pide de un dataset cerrado para él: ninguna fila. */
const CLOSED: AccessDecision = {
  rows: { kind: "none" },
  masked: [],
  hidden: [],
  required: [],
  compared: [],
};

/** La pieza del documento a la que apunta la ruta de un problema: `/relations/x/on/0`. */
function pieceOf(path: string): [string, string] {
  const [, kind = "", name = ""] = path.split("/");
  return [kind, name.replaceAll("~1", "/").replaceAll("~0", "~")];
}

export function prepare(input: ModelEngineInput): Prepared {
  const { model, datasets, subject } = input;
  const read = validateDataModelQuestion(input.question, model);
  if (!read.ok) {
    const unknown = read.problems.find((problem) => problem.reason === "unknown_name");
    if (unknown !== undefined) throw modelError("unknown_name", { name: unknown.params.name });
    const [first] = read.problems;
    throw questionError(first?.reason ?? "invalid_question", { problems: [...read.problems] });
  }
  const question = read.question;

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
  let brokenCalendar = false;
  let brokenRates = false;
  const checked = checkDataModelDatasets(model, definitions, input.workspace.currency);
  for (const problem of checked.problems) {
    const [kind, name] = pieceOf(problem.path);
    if (kind === "time") brokenCalendar = true;
    else if (kind === "rates") brokenRates = true;
    else if (kind === "tables" || kind === "relations" || kind === "measures") {
      broken[kind].add(name);
    } else if (kind === "dimensions") broken.dimensions.add(name);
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
      decision: closed ? CLOSED : policy === undefined ? null : decideAccess(policy, subject),
      broken: broken.tables.has(name) || dataset === null,
    });
  }

  return {
    input,
    model,
    question,
    tables,
    brokenRelations: broken.relations,
    brokenMeasures: broken.measures,
    brokenDimensions: broken.dimensions,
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

/** La política del dataset tiene que poder aplicarse entera, o no se entrega nada (ADR 0032). */
export function checkPolicy(table: PreparedTable): void {
  if (table.decision === null || table.dataset === null) return;
  openAccessGate(table.decision, table.dataset.definition.columns);
}

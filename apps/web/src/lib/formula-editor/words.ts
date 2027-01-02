/**
 * A formula with the names people read (ADR 0390). What is stored names each measure, table and column
 * by its internal name (`[lluvia_mm]`), which does not change when someone renames it; whoever writes
 * it reads and types what the list beside the page calls them (`[Lluvia]`).
 */
import {
  FORMULA_FUNCTIONS,
  type FormulaNode,
  type ParsedFormula,
  parseFormula,
  printFormula,
} from "@mixto/core/formula";
import type { Aggregation } from "@/lib/page-editor/column-use";
import type { FormulaName } from "./assist";

export interface Named {
  readonly name: string;
  /** What people call it; without one, its name. */
  readonly label: string | null;
}

export interface NamedColumn extends Named {
  /** How it is calculated when one figure of it is asked for. */
  readonly usual: Aggregation;
  /** The cut of the model it is, if the model declares one. */
  readonly cut: string | null;
  /** It is kept from everyone: a formula that has it says so, and it is not offered. */
  readonly hidden?: boolean;
}

/** What a formula of a model can name. */
export interface FormulaVocabulary {
  readonly measures: readonly Named[];
  /** What an answer is cut by, in `TOTAL([Ventas], [Zona])`. */
  readonly cuts: readonly Named[];
  readonly tables: readonly (Named & { readonly columns: readonly NamedColumn[] })[];
}

export interface FormulaWords {
  readonly write: (formula: FormulaNode) => string;
  /** What someone typed. Each problem and each span is of that same text. */
  readonly read: (text: string) => ParsedFormula;
  readonly measure: (name: string) => FormulaName | null;
  readonly column: (table: string, column: string) => FormulaName | null;
  /** How many rows a table has. */
  readonly rows: (table: string) => FormulaName | null;
  /** Everything it can name, to offer it while it is typed. */
  readonly names: readonly FormulaName[];
}

const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
/** What people read of it: a blank label says nothing. */
const labelOf = ({ name, label }: Named) => (label?.trim() ? label : name);
const bracketed = (text: string) => `[${text.replaceAll("]", "]]")}]`;

/** Things told apart by what is written between brackets. */
interface Scope<Thing> {
  /** How each one is written there; `null` if there it cannot be told from another. */
  readonly textOf: (thing: Thing) => string | null;
  readonly find: (text: string) => Thing | undefined;
}

/**
 * Each one by its label, which is all that whoever writes sees: the internal name of another does not
 * take it away. Only what shares its label goes by its internal name, and then nobody else is called
 * that. `always` says which ones can be written with it: a column alone cannot, because there a bare
 * name is a measure.
 */
function scopeOf<Thing>(
  all: readonly { readonly thing: Thing; readonly named: Named; readonly always: boolean }[],
): Scope<Thing> {
  const count = (keys: readonly string[]) => {
    const times = new Map<string, number>();
    for (const key of keys) times.set(key, (times.get(key) ?? 0) + 1);
    return (key: string) => times.get(key) ?? 0;
  };
  const pieces = all.map(({ thing, named, always }) => {
    const label = labelOf(named);
    return { thing, always, label, name: named.name, called: fold(label), key: fold(named.name) };
  });
  const called = count(pieces.map((one) => one.called));
  const named = count(pieces.flatMap((one) => (one.always ? [one.key] : [])));
  const technical = count(pieces.flatMap((one) => (one.always ? [] : [one.key])));

  // One that goes by its name leaves without a label whoever was called that, and so on.
  const unlabeled = new Set(pieces.filter((one) => called(one.called) > 1));
  for (let before = -1; before !== unlabeled.size; ) {
    before = unlabeled.size;
    const taken = new Set([...unlabeled].flatMap((one) => (one.always ? [one.key] : [])));
    for (const one of pieces) if (!unlabeled.has(one) && taken.has(one.called)) unlabeled.add(one);
  }

  const texts = new Map<Thing, string>();
  const exact = new Map<string, Thing>();
  const loose = new Map<string, Thing>();
  for (const one of pieces) {
    if (unlabeled.has(one)) continue;
    texts.set(one.thing, one.label);
    exact.set(one.label, one.thing);
    loose.set(one.called, one.thing);
  }
  for (const one of pieces) {
    const { thing, name, key } = one;
    const others = called(key) - (one.called === key ? 1 : 0);
    if (one.always && unlabeled.has(one)) {
      texts.set(thing, name);
      exact.set(name, thing);
    }
    // Nobody is shown it by its name, and whoever knows it can type it where nothing is called that.
    if (others > 0) continue;
    if (one.always) {
      exact.set(name, thing);
      if (named(key) === 1) loose.set(key, thing);
    } else if (named(key) === 0 && technical(key) === 1) loose.set(key, thing);
  }
  return {
    textOf: (thing) => texts.get(thing) ?? null,
    find: (text) => exact.get(text) ?? loose.get(fold(text)),
  };
}

/** What the formula of a column of a table can name: the other columns of the same table. */
export type TableWords = Pick<FormulaWords, "write" | "read" | "names"> & {
  readonly column: (name: string) => FormulaName | null;
};

/** A formula over the columns of one table, where each one is written alone. */
export function tableWords(columns: readonly Named[]): TableWords {
  const scope = scopeOf(
    columns.map((named) => ({ thing: named.name, named, always: true as const })),
  );
  const change = (name: (written: string) => string | null | undefined) => (node: FormulaNode) =>
    renamed(node, (one) =>
      one.kind === "column" ? { ...one, name: name(one.name) ?? one.name } : one,
    );
  const shown = change(scope.textOf);
  const stored = change(scope.find);
  const nameOf = (own: Named): FormulaName => ({
    insert: bracketed(scope.textOf(own.name) ?? own.name),
    label: labelOf(own),
    kind: "column",
  });
  return {
    write: (formula) => printFormula(shown(formula)),
    read: (text) => {
      const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
      return parsed.ok ? { ...parsed, formula: stored(parsed.formula) } : parsed;
    },
    column: (name) => {
      const own = columns.find((one) => one.name === name);
      return own === undefined ? null : nameOf(own);
    },
    names: columns.map(nameOf),
  };
}

type Leaf =
  | { readonly kind: "measure"; readonly name: string }
  | { readonly kind: "column"; readonly table: string; readonly name: string };

/** The same tree with each name changed: the path of each part, and so its place, stays. */
function renamed(
  node: FormulaNode,
  change: (leaf: Exclude<FormulaNode, { kind: "call" | "value" | "variable" }>) => FormulaNode,
): FormulaNode {
  switch (node.kind) {
    case "call":
      return { ...node, args: node.args.map((arg) => renamed(arg, change)) };
    case "value":
    case "variable":
      return node;
    default:
      return change(node);
  }
}

export function formulaWords({ measures, cuts, tables }: FormulaVocabulary): FormulaWords {
  const measureLeaf = new Map<string, Leaf>(
    measures.map(({ name }) => [name, { kind: "measure", name }]),
  );
  const columnKey = (table: string, column: string) => JSON.stringify([table, column]);
  const columnLeaf = new Map<string, Leaf>(
    tables.flatMap(({ name: table, columns }) =>
      columns.map(({ name }) => [columnKey(table, name), { kind: "column", table, name }] as const),
    ),
  );
  const leaves = scopeOf<Leaf>([
    ...measures.flatMap((named) => {
      const thing = measureLeaf.get(named.name);
      return thing === undefined ? [] : [{ thing, named, always: true }];
    }),
    ...tables.flatMap((table) =>
      table.columns.flatMap((named) => {
        const thing = columnLeaf.get(columnKey(table.name, named.name));
        return thing === undefined ? [] : [{ thing, named, always: false }];
      }),
    ),
  ]);
  const always = (named: Named) => ({ thing: named.name, named, always: true });
  const tableScope = scopeOf(tables.map(always));
  const cutScope = scopeOf(cuts.map(always));
  const columnScopes = new Map(
    tables.map((table) => [table.name, scopeOf(table.columns.map(always))]),
  );
  const tableText = (name: string) => tableScope.textOf(name) ?? name;

  /** As it is written: with its name between brackets, or with its table before. */
  const shown = (node: FormulaNode): FormulaNode =>
    renamed(node, (one) => {
      if (one.kind === "measure") {
        const leaf = measureLeaf.get(one.name);
        return { ...one, name: (leaf && leaves.textOf(leaf)) ?? one.name };
      }
      if (one.kind === "table") return { ...one, name: tableText(one.name) };
      if (one.table === undefined) return { ...one, name: cutScope.textOf(one.name) ?? one.name };
      const leaf = columnLeaf.get(columnKey(one.table, one.name));
      const alone = leaf === undefined ? null : leaves.textOf(leaf);
      if (alone !== null) return { kind: "measure", name: alone };
      return {
        kind: "column",
        table: tableText(one.table),
        name: columnScopes.get(one.table)?.textOf(one.name) ?? one.name,
      };
    });
  /** What was typed, with the names of the model. What nobody is called stays, to say so there. */
  const stored = (node: FormulaNode): FormulaNode =>
    renamed(node, (one) => {
      if (one.kind === "measure") return leaves.find(one.name) ?? one;
      if (one.kind === "table") return { ...one, name: tableScope.find(one.name) ?? one.name };
      if (one.table === undefined) return { ...one, name: cutScope.find(one.name) ?? one.name };
      const table = tableScope.find(one.table) ?? one.table;
      return { ...one, table, name: columnScopes.get(table)?.find(one.name) ?? one.name };
    });

  const write = (formula: FormulaNode) => printFormula(shown(formula));
  const measureName = (own: Named): FormulaName => ({
    insert: write({ kind: "measure", name: own.name }),
    label: labelOf(own),
    kind: "measure",
  });
  const columnName = (table: string, own: NamedColumn): FormulaName => {
    const insert = write({ kind: "column", table, name: own.name });
    const { usual, cut } = own;
    return {
      insert,
      label: labelOf(own),
      kind: "column",
      as: {
        figure: summarized(usual, insert),
        ...(cut === null ? {} : { cut: bracketed(cutScope.textOf(cut) ?? cut) }),
      },
    };
  };
  const rowsName = (own: Named): FormulaName => {
    const table = bracketed(tableText(own.name));
    return {
      insert: `COUNTROWS(${table})`,
      label: labelOf(own),
      kind: "table",
      as: { table },
    };
  };
  const tableOf = (name: string) => tables.find((one) => one.name === name);
  return {
    write,
    read: (text) => {
      const parsed = parseFormula(text, { kind: "model" });
      return parsed.ok ? { ...parsed, formula: stored(parsed.formula) } : parsed;
    },
    measure: (name) => {
      const found = measures.find((one) => one.name === name);
      return found === undefined ? null : measureName(found);
    },
    column: (table, name) => {
      const found = tableOf(table)?.columns.find((one) => one.name === name);
      return found === undefined ? null : columnName(table, found);
    },
    rows: (table) => {
      const found = tableOf(table);
      return found === undefined ? null : rowsName(found);
    },
    names: [
      ...measures.map(measureName),
      ...tables.flatMap(({ name, columns }) =>
        columns.filter((one) => one.hidden !== true).map((one) => columnName(name, one)),
      ),
      ...tables.map(rowsName),
    ],
  };
}

/** A calculation of the list as the formula writes it. */
const WRITTEN = {
  sum: "sum",
  avg: "average",
  min: "min",
  max: "max",
  count: "count",
  count_distinct: "countunique",
} as const;
export const summarized = (agg: Aggregation, column: string): string =>
  `${FORMULA_FUNCTIONS.get(WRITTEN[agg])?.text ?? ""}(${column})`;

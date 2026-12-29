/**
 * The calculated fields of a widget, to write them with the formula editor (F3 task 27). It reads and
 * changes the page document as plain JSON, the same the editor has: it does not validate it, that is
 * done by the server check, which then says what is wrong with each formula and where.
 *
 * What is saved with ratio, share or cumulative is not converted (ADR 0274): it is shown with the
 * equivalent formula, and stays saved as it was.
 */
import { FORMULA_VARIABLE_TYPES, formulaPieces, jsonPointer } from "@mixto/core";
import { type FormulaNode, formulaNodeSchema, printFormula } from "@mixto/core/formula";
import type { FormulaCheck, FormulaName } from "@/lib/formula-editor/assist";
import { isRecord } from "./document";
import type { DocumentObject, EditorDataset } from "./model";

/** A widget that reads a dataset, with what its shape already has. */
export interface FormulaWidget {
  /** Its place in `widgets`. */
  readonly index: number;
  readonly id: string;
  readonly title: string | null;
  readonly dataset: string;
  /** Whether the shape groups or summarizes: a formula then carries summaries. */
  readonly aggregated: boolean;
  readonly measures: readonly string[];
  /** The calculated ones that can be read. Each one says its place in the document list. */
  readonly calculated: readonly CalculatedField[];
  /**
   * The name of each calculated one of the document that has one, whether it can be read or not (a
   * half-written one also takes its name and place).
   */
  readonly named: readonly { readonly index: number; readonly name: string }[];
  /**
   * Whether the widget is compared with another period: only then `COMPARED` and `CHANGE` are
   * valid.
   */
  readonly comparesPeriods: boolean;
}

export type CalculatedField = {
  /** Its place in the document's `calculated`, also counting those that cannot be read. */
  readonly index: number;
  readonly name: string;
  readonly text: string;
} & (
  | { readonly op: "formula" }
  /** Ratio, share or cumulative: it is not edited here, and its equivalent formula is shown. */
  | { readonly op: "ratio" | "share" | "cumulative" }
);

/** The calculated one that was opened to write it: its place and name at that moment. */
export interface OpenedField {
  readonly index: number;
  readonly name: string;
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** A name written as a formula writes it: `[name]`, with `]` doubled. */
export const bracket = (name: string) => `[${name.replaceAll("]", "]]")}]`;

function fieldOf(raw: unknown, index: number): CalculatedField | null {
  if (!isRecord(raw)) return null;
  const name = text(raw.name);
  if (name === null) return null;
  if (raw.op === "formula") {
    const parsed = formulaNodeSchema.safeParse(raw.formula);
    return parsed.success ? { index, name, op: "formula", text: printFormula(parsed.data) } : null;
  }
  if (raw.op === "ratio") {
    const [top, bottom] = [text(raw.numerator), text(raw.denominator)];
    return top === null || bottom === null
      ? null
      : { index, name, op: "ratio", text: `${bracket(top)} / ${bracket(bottom)}` };
  }
  const field = text(raw.field);
  if (field === null) return null;
  if (raw.op === "share")
    return { index, name, op: "share", text: `${bracket(field)} / TOTAL(${bracket(field)})` };
  if (raw.op === "cumulative")
    return { index, name, op: "cumulative", text: `RUNNING(${bracket(field)})` };
  return null;
}

/** The widgets of the document that read a dataset. Those that read a model use its metrics. */
export function formulaWidgets(document: DocumentObject | null): FormulaWidget[] {
  if (document === null) return [];
  return list(document.widgets).flatMap((raw, index) => {
    if (!isRecord(raw) || !isRecord(raw.data)) return [];
    const id = text(raw.id);
    const dataset = text(raw.data.dataset);
    if (id === null || dataset === null) return [];
    const shape = isRecord(raw.data.shape) ? raw.data.shape : {};
    const measures = list(shape.measures).flatMap((one) =>
      isRecord(one) && typeof one.name === "string" ? [one.name] : [],
    );
    const against =
      isRecord(raw.data.compare) && isRecord(raw.data.compare.against)
        ? raw.data.compare.against.kind
        : undefined;
    return [
      {
        index,
        id,
        title: text(raw.title),
        dataset,
        aggregated: list(shape.groupBy).length > 0 || measures.length > 0,
        measures,
        calculated: list(shape.calculated).flatMap((one, at) => fieldOf(one, at) ?? []),
        named: list(shape.calculated).flatMap((one, at) => {
          const name = isRecord(one) ? text(one.name) : null;
          return name === null ? [] : [{ index: at, name }];
        }),
        comparesPeriods: typeof against === "string" && against !== "measure",
      },
    ];
  });
}

/** The dataset the widget reads, by the page alias. */
export function datasetOfWidget(
  document: DocumentObject,
  widget: FormulaWidget,
  datasets: readonly EditorDataset[],
): EditorDataset | undefined {
  const alias = isRecord(document.datasets) ? document.datasets[widget.dataset] : undefined;
  const id = isRecord(alias) ? text(alias.id) : null;
  return id === null ? undefined : datasets.find((one) => one.id === id.toLowerCase());
}

/**
 * Where the calculated one that was opened is now, in today's document: at its place if its name is
 * still there, or otherwise, the only one with that name. `null` if it is no longer there, if there are
 * two with its name or if it stopped being a formula that can be read: then what was typed cannot be
 * applied to any field.
 */
export function placeOf(widget: FormulaWidget, opened: OpenedField): number | null {
  const isFormula = (index: number) =>
    widget.calculated.some(
      (one) => one.index === index && one.op === "formula" && one.name === opened.name,
    );
  if (widget.named.some((one) => one.index === opened.index && one.name === opened.name))
    return isFormula(opened.index) ? opened.index : null;
  const same = widget.named.filter((one) => one.name === opened.name);
  const [only] = same;
  return same.length === 1 && only !== undefined && isFormula(only.index) ? only.index : null;
}

/**
 * What the calculated one at place `at` of the document can name (or a new one, at the end): the
 * dataset columns, the widget's measures and earlier calculated ones, and the single-value variables
 * of the page.
 */
export function namesForField(
  document: DocumentObject,
  widget: FormulaWidget,
  at: number | null,
  dataset: EditorDataset | undefined,
): FormulaName[] {
  const before = at === null ? widget.named : widget.named.filter((one) => one.index < at);
  const variables = isRecord(document.variables) ? Object.entries(document.variables) : [];
  return [
    ...[...widget.measures, ...before.map((one) => one.name)].map((name) => ({
      insert: bracket(name),
      label: name,
      kind: "measure" as const,
    })),
    ...(dataset?.columns ?? []).map((column) => ({
      insert: bracket(column.name),
      label: column.label ?? column.name,
      kind: "column" as const,
    })),
    ...variables.flatMap(([name, variable]) =>
      isRecord(variable) &&
      typeof variable.type === "string" &&
      Object.hasOwn(FORMULA_VARIABLE_TYPES, variable.type)
        ? [{ insert: `@${name}`, label: text(variable.label) ?? name, kind: "variable" as const }]
        : [],
    ),
  ];
}

/**
 * What a loose name is in that formula: a measure or an earlier calculated one, or otherwise, a column.
 */
export function measuresForField(widget: FormulaWidget, at: number | null): ReadonlySet<string> {
  const before = at === null ? widget.named : widget.named.filter((one) => one.index < at);
  return new Set([...widget.measures, ...before.map((one) => one.name)]);
}

/**
 * The document with the formula put in the calculated one at place `at` of the document, or in a new
 * one at the end with that name. It changes only that calculated one, and only if at that place of the
 * widget there is still a formula with that name: otherwise, it returns `null` and nothing changes, so
 * as not to write over another field. It also says at which place it ended up. It does not touch what
 * it receives. `showFormula`, if it was there, stays.
 */
export function withFormula(
  document: DocumentObject,
  widget: FormulaWidget,
  at: number | null,
  name: string,
  formula: FormulaNode,
): { readonly document: DocumentObject; readonly index: number } | null {
  const widgets = list(document.widgets).slice();
  const raw = widgets[widget.index];
  if (!isRecord(raw) || !isRecord(raw.data) || raw.id !== widget.id) return null;
  const shape = isRecord(raw.data.shape) ? raw.data.shape : {};
  const calculated = list(shape.calculated).slice();
  const index = at ?? calculated.length;
  if (at === null) calculated.push({ name, op: "formula", formula });
  else {
    const old = calculated[at];
    if (!isRecord(old) || old.name !== name || old.op !== "formula") return null;
    const kept = typeof old.showFormula === "boolean" ? { showFormula: old.showFormula } : {};
    calculated[at] = { name, op: "formula", formula, ...kept };
  }
  widgets[widget.index] = { ...raw, data: { ...raw.data, shape: { ...shape, calculated } } };
  return { document: { ...document, widgets }, index };
}

/**
 * What the server check said of the calculated one at place `at` of the document, with the path inside
 * its formula.
 */
export function reviewOfField(
  problems: readonly {
    readonly path: string;
    readonly reason: string;
    readonly params: Readonly<Record<string, unknown>>;
  }[],
  widget: FormulaWidget,
  at: number,
): ReturnType<FormulaCheck> {
  const prefix = jsonPointer(["widgets", widget.index, "data", "shape", "calculated", at]);
  const formula = `${prefix}/formula`;
  return problems.flatMap((one) => {
    // A problem of the whole calculated one (its name, or the formula without a place) is said over
    // all of it.
    const path =
      one.path === formula || one.path.startsWith(`${formula}/`)
        ? one.path.slice(formula.length)
        : one.path === prefix || one.path.startsWith(`${prefix}/`)
          ? ""
          : null;
    return path === null ? [] : [{ path, reason: one.reason, params: one.params }];
  });
}

/**
 * What is known without asking the server: that each name exists. The rest (types, levels, currencies,
 * permissions) is said by the server check when the formula is already in the document.
 */
export function namesCheck(
  names: readonly FormulaName[],
  dataset: EditorDataset | undefined,
): FormulaCheck {
  const known = new Set(names.map((one) => one.insert));
  return (formula) =>
    [...formulaPieces(formula)].flatMap(({ node, path }) => {
      const written =
        node.kind === "measure"
          ? bracket(node.name)
          : node.kind === "column" && node.table === undefined && dataset !== undefined
            ? bracket(node.name)
            : node.kind === "variable"
              ? `@${node.name}`
              : null;
      return written === null || known.has(written)
        ? []
        : [{ path: jsonPointer(path), reason: "formula_unknown_name", params: { name: written } }];
    });
}

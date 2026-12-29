/**
 * Los campos calculados de un widget, para escribirlos con el editor de fórmulas (F3 tarea 27). Lee y
 * cambia el documento de página como JSON llano, el mismo que tiene el editor: no lo valida, eso lo hace
 * la revisión del servidor, que dice después qué tiene mal cada fórmula y dónde.
 *
 * Lo guardado con razón, participación o acumulado no se convierte (ADR 0274): se muestra con la fórmula
 * que equivale, y sigue guardado como estaba.
 */
import { FORMULA_VARIABLE_TYPES, formulaPieces, jsonPointer } from "@mixto/core";
import { type FormulaNode, formulaNodeSchema, printFormula } from "@mixto/core/formula";
import type { FormulaCheck, FormulaName } from "@/lib/formula-editor/assist";
import { isRecord } from "./document";
import type { DocumentObject, EditorDataset } from "./model";

/** Un widget que lee un dataset, con lo que su forma ya tiene. */
export interface FormulaWidget {
  /** Su lugar en `widgets`. */
  readonly index: number;
  readonly id: string;
  readonly title: string | null;
  readonly dataset: string;
  /** Si la forma agrupa o resume: una fórmula lleva entonces resúmenes. */
  readonly aggregated: boolean;
  readonly measures: readonly string[];
  /** Los calculados que se saben leer. Cada uno dice su lugar en la lista del documento. */
  readonly calculated: readonly CalculatedField[];
  /**
   * El nombre de cada calculado del documento que tiene uno, se sepa leer o no (uno a medio escribir
   * también ocupa su nombre y su lugar).
   */
  readonly named: readonly { readonly index: number; readonly name: string }[];
  /** Si el widget se compara con otro período: solo entonces valen `COMPARED` y `CHANGE`. */
  readonly comparesPeriods: boolean;
}

export type CalculatedField = {
  /** Su lugar en `calculated` del documento, contando también los que no se saben leer. */
  readonly index: number;
  readonly name: string;
  readonly text: string;
} & (
  | { readonly op: "formula" }
  /** Razón, participación o acumulado: no se edita aquí, y se muestra su fórmula equivalente. */
  | { readonly op: "ratio" | "share" | "cumulative" }
);

/** El calculado que se abrió para escribirlo: su lugar y su nombre en ese momento. */
export interface OpenedField {
  readonly index: number;
  readonly name: string;
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** Un nombre escrito como lo escribe una fórmula: `[nombre]`, con `]` doblado. */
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

/** Los widgets del documento que leen un dataset. Los que leen un modelo usan sus métricas. */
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

/** El dataset que lee el widget, por el alias de la página. */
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
 * Dónde está ahora el calculado que se abrió, en el documento de ahora: en su lugar si ahí sigue su
 * nombre, o si no, el único con ese nombre. `null` si ya no está, si hay dos con su nombre o si dejó de
 * ser una fórmula que se sepa leer: entonces lo escrito no se puede aplicar a ningún campo.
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
 * Lo que puede nombrar el calculado del lugar `at` del documento (o uno nuevo, al final): las columnas
 * del dataset, las medidas y los calculados anteriores del widget, y las variables de un solo valor de
 * la página.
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

/** Qué es un nombre suelto en esa fórmula: una medida o un calculado anterior, o si no, una columna. */
export function measuresForField(widget: FormulaWidget, at: number | null): ReadonlySet<string> {
  const before = at === null ? widget.named : widget.named.filter((one) => one.index < at);
  return new Set([...widget.measures, ...before.map((one) => one.name)]);
}

/**
 * El documento con la fórmula puesta en el calculado del lugar `at` del documento, o en uno nuevo al
 * final con ese nombre. Cambia solo ese calculado, y solo si en ese lugar del widget sigue una fórmula
 * con ese nombre: si no, devuelve `null` y nada cambia, para no escribir sobre otro campo. Dice también
 * en qué lugar quedó. No toca lo que recibe. `showFormula`, si estaba, se queda.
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
 * Lo que dijo la revisión del servidor del calculado del lugar `at` del documento, con la ruta dentro de
 * su fórmula.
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
    // Un problema del calculado entero (su nombre, o la fórmula sin lugar) se dice sobre toda ella.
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
 * Lo que se sabe sin preguntarle al servidor: que cada nombre exista. Lo demás (tipos, niveles, monedas,
 * permisos) lo dice la revisión del servidor cuando la fórmula ya está en el documento.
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

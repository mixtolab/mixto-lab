/**
 * Una regla de comparación con nombre, versión 1 (tarea 7 de F2, ADR 0162): lo que se guarda por
 * espacio de trabajo y se reutiliza en cualquier página. El nombre no va en el documento: es la
 * llave con que la nombra una página (`compare.against = { kind: "rule", name }`).
 *
 * Hay dos reglas de alineado, y las dos las define quien las escribe. El producto no trae
 * ninguna hecha.
 */
import { z } from "zod";
import { DATASET_COLUMN_NAME_MAX_LENGTH } from "./datasets";
import { defineDocument } from "./documents";
import { type Page, SHIFT_UNITS } from "./page-document";

/** Cuántas reglas guarda un espacio. Al llegar, crear otra se rechaza. */
export const COMPARISON_RULES_MAX = 500;
/** Lo más que se puede desplazar, en la unidad elegida: lo mismo que `shift` en una página. */
export const COMPARISON_SHIFT_MAX = 1000;

const columnName = z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH);
const datasetId = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

export const comparisonRuleV1Schema = z.strictObject({
  alignment: z.discriminatedUnion("kind", [
    /** Tantos días, semanas, meses o años atrás. */
    z.strictObject({
      kind: z.literal("shift"),
      amount: z.number().int().min(1).max(COMPARISON_SHIFT_MAX),
      unit: z.enum(SHIFT_UNITS),
    }),
    /** Un dataset del espacio que dice qué fecha se compara con cuál. */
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
 * Las reglas con nombre que una página nombra: en la comparación de un widget (la principal o una
 * de `extra`) o en el valor por defecto de una variable de comparación. Son las únicas que la
 * página puede usar: un valor que llega por la dirección web no puede sumar otra.
 */
export function pageComparisonRuleNames(page: Pick<Page, "variables" | "widgets">): string[] {
  const names = new Set<string>();
  for (const variable of Object.values(page.variables)) {
    if (variable.type === "comparison" && variable.default?.kind === "rule") {
      names.add(variable.default.name);
    }
  }
  for (const widget of page.widgets) {
    const results = [widget.data, ...Object.values(widget.data?.extra ?? {})];
    for (const result of results) {
      const against = result?.compare?.against;
      if (against?.kind === "rule") names.add(against.name);
    }
  }
  return [...names].sort();
}

/**
 * Los datasets que una página usa: los que declara y los calendarios de las reglas que nombra.
 * Es la lista que miran la comprobación de referencias, la publicación, la ruta de datos en lote
 * y el contexto para agentes. Una regla que no está en `rules` no suma nada aquí: quien revisa
 * referencias la reporta aparte, con `pageComparisonRuleNames`.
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

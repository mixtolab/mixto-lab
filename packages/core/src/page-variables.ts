/**
 * Los valores de las variables de una página (ADR 0178). Un valor tiene la forma del `default` de
 * su variable en el documento v1 (ADR 0151): un rango de fechas es `{ kind: "fixed", from, to }`
 * o `{ kind: "relative", preset, days, previous }`, y «nada elegido» es `null`.
 *
 * El valor llega de afuera (la dirección web, la preferencia guardada, la petición de datos) y no
 * pasa por `validatePage`. Aquí se revisa con el mismo esquema y las mismas reglas que el valor
 * por defecto: no hay una segunda lista de lo que vale.
 */
import { pageComparisonRuleNames } from "./comparison-rule";
import {
  checkVariable,
  isStorableText,
  type Page,
  type PageProblem,
  type PageVariable,
  type PageWidget,
  pageVariableSchema,
} from "./page-document";

export type PageVariableValue = PageVariable["default"];
export type PageVariableValues = Readonly<Record<string, PageVariableValue>>;

export type ParsedVariableValue =
  | { readonly ok: true; readonly value: PageVariableValue }
  | { readonly ok: false };

const INVALID: ParsedVariableValue = { ok: false };

/** Ningún texto del valor puede ser uno que la base no guarda (U+0000, medio par sustituto). */
function storable(value: PageVariableValue): boolean {
  if (typeof value === "string") return isStorableText(value);
  if (Array.isArray(value)) return value.every((v) => typeof v !== "string" || isStorableText(v));
  if (value !== null && typeof value === "object") {
    return Object.values(value).every((v) => typeof v !== "string" || isStorableText(v));
  }
  return true;
}

/**
 * `raw` como valor de la variable `declared`, o `{ ok: false }` si no le calza: otro tipo, fuera
 * de rango, una fecha que no existe, un rango al revés, un campo que no es candidato, o una
 * comparación por una regla que la página no nombra (`pageRules`, de `pageComparisonRuleNames`: lo
 * que llega de afuera no suma reglas ni sus calendarios, ADR 0162). El valor que
 * sale tiene sus claves siempre en el mismo orden (el del esquema), así dos valores iguales se
 * escriben igual vengan de donde vengan.
 */
export function parseVariableValue(
  declared: PageVariable,
  raw: unknown,
  pageRules: ReadonlySet<string>,
): ParsedVariableValue {
  const parsed = parseShape(declared, raw);
  if (!parsed.ok || declared.type !== "comparison") return parsed;
  const value = parsed.value;
  const isRule = value !== null && typeof value === "object" && "kind" in value;
  return isRule && value.kind === "rule" && !pageRules.has(value.name) ? INVALID : parsed;
}

/** `raw` contra el tipo de la variable, sin mirar el resto de la página. */
function parseShape(declared: PageVariable, raw: unknown): ParsedVariableValue {
  const parsed = pageVariableSchema.safeParse({ ...declared, default: raw });
  if (!parsed.success) return INVALID;
  const problems: PageProblem[] = [];
  checkVariable("value", parsed.data, problems);
  const value = parsed.data.default;
  return problems.length === 0 && storable(value) ? { ok: true, value } : INVALID;
}

/** El valor por defecto de una variable, escrito como cualquier otro valor. */
export function defaultVariableValue(declared: PageVariable): PageVariableValue {
  // Sin mirar las reglas: la que nombra un valor por defecto es de la página por definición.
  const parsed = parseShape(declared, declared.default);
  return parsed.ok ? parsed.value : declared.default;
}

/**
 * Los valores de todas las variables de la página: de `given`, los que calzan con su tipo; lo que
 * falta o no calza, su valor por defecto. Los nombres que la página no declara se ignoran, y si
 * `given` no es un objeto, todas quedan en su valor por defecto.
 */
export function variableValuesFrom(
  page: Pick<Page, "variables" | "widgets">,
  given: unknown,
): PageVariableValues {
  const rules = new Set(pageComparisonRuleNames(page));
  const record: Record<string, unknown> =
    given !== null && typeof given === "object" && !Array.isArray(given) ? { ...given } : {};
  return Object.fromEntries(
    Object.entries(page.variables).map(([name, variable]) => {
      if (Object.hasOwn(record, name)) {
        const parsed = parseVariableValue(variable, record[name], rules);
        if (parsed.ok) return [name, parsed.value];
      }
      return [name, defaultVariableValue(variable)];
    }),
  );
}

/**
 * Las variables de las que dependen los datos de un widget: las que nombra su enlace (`data` o
 * `modelData`), en
 * un parámetro, un filtro, una ranura, el orden o la comparación, también en sus formas
 * adicionales. Cambiar otra variable no cambia lo que el servidor le entrega. En `data`, un objeto
 * con `kind: "variable"` es siempre una referencia: un valor fijo es un texto, un número, un
 * booleano, `null` o una lista de ellos. Así un lugar nuevo que acepte una variable queda incluido
 * sin tocar esta función. `visibleWhen` no está aquí: decide si el widget se ve, no sus datos.
 */
export function widgetDataVariables(widget: PageWidget): readonly string[] {
  const names = new Set<string>();
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== "object") return;
    if ("kind" in node && node.kind === "variable" && "name" in node) {
      if (typeof node.name === "string") names.add(node.name);
      return;
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(widget.data);
  visit(widget.modelData);
  return [...names].sort();
}

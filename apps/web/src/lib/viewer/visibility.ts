/**
 * `visibleWhen` con lo que se sabe hoy (ADR 0166). Se resuelve en el servidor: lo que no se ve no
 * viaja al navegador ni se le piden datos.
 *
 * - Grupo: todavía no hay grupos de personas que preguntar (F3), así que nadie está en ninguno y
 *   la condición no se cumple. Se cierra a propósito: mostrarlo abriría un acceso.
 * - Variables: contra el valor con que se está viendo la página, que sale de la dirección web, la
 *   preferencia o el valor por defecto (ADR 0178). Decide qué se dibuja; no es un permiso: quien ve
 *   la página puede elegir el valor de cualquier variable.
 */
import {
  defaultVariableValue,
  type Page,
  type PageVariableValues,
  type PageWidget,
} from "@mixto/core";

type Condition = NonNullable<PageWidget["visibleWhen"]>[number];

/** El valor por defecto de cada variable de la página. */
export function defaultValues(variables: Page["variables"]): PageVariableValues {
  return Object.fromEntries(
    Object.entries(variables).map(([name, v]) => [name, defaultVariableValue(v)]),
  );
}

const isEmpty = (value: unknown): boolean =>
  value === null ||
  value === undefined ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

function holds(condition: Condition, values: Readonly<Record<string, unknown>>): boolean {
  if (condition.kind === "group") return false;
  const value = Object.hasOwn(values, condition.name) ? values[condition.name] : null;
  if (!("values" in condition)) {
    return condition.kind === "variable_set" ? !isEmpty(value) : isEmpty(value);
  }
  const chosen: readonly unknown[] = Array.isArray(value) ? value : [value];
  const matches = chosen.some((item) => condition.values.some((v) => v === item));
  return condition.kind === "variable_in" ? matches : !matches;
}

/**
 * Los widgets que se ven: los que cumplen todas sus condiciones y cuyos contenedores, hasta
 * arriba, también se ven. Un ciclo de contenedores (que el documento rechaza) no se ve.
 */
export function visibleWidgets(
  widgets: readonly PageWidget[],
  values: Readonly<Record<string, unknown>>,
): Set<string> {
  const byId = new Map(widgets.map((w) => [w.id, w]));
  const own = (w: PageWidget) => (w.visibleWhen ?? []).every((c) => holds(c, values));
  const out = new Set<string>();
  for (const widget of widgets) {
    const seen = new Set<string>();
    let current: PageWidget | undefined = widget;
    while (current && own(current) && !seen.has(current.id)) {
      seen.add(current.id);
      const parent: string | undefined = current.layout.parent?.widget;
      if (parent === undefined) {
        out.add(widget.id);
        break;
      }
      current = byId.get(parent);
    }
  }
  return out;
}

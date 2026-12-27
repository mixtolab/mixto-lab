/**
 * Qué hace un evento de un widget en la página (ADR 0195). El widget solo emite el nombre del
 * evento y lo que lo acompaña; qué variable se escribe, cuál se limpia y qué página se abre lo dice
 * el documento, y se resuelve aquí. No navega ni guarda: devuelve lo que hay que hacer.
 *
 * Lo usa el navegador: no importa nada en ejecución (el barril de `@mixto/core` trae Zod). La
 * revisión completa de cada valor la hace el servidor al leer la dirección (ADR 0178); aquí solo se
 * descarta lo que a simple vista no es del tipo, para no navegar a una dirección que va a rechazar.
 */
import type { PageVariableValue } from "@mixto/core";
import type {
  WidgetEventDetail,
  WidgetEventUse,
  WidgetResult,
  WidgetVariable,
} from "@mixto/widgets";
import type { ViewInteraction, ViewVariable } from "./model";
import { type PassValue, sameValue } from "./variables-url";

const DATE = /^\d{4}-\d{2}-\d{2}/;
const TEXT_MAX = 1000;
const CHOICE_MAX = 200;

const isChoice = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= CHOICE_MAX;
const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const isKinded = (value: unknown): boolean =>
  typeof value === "object" && value !== null && !Array.isArray(value) && "kind" in value;

/** Si un valor que eligió un control tiene, a simple vista, la forma del tipo de la variable. */
export function fitsVariable(variable: ViewVariable, value: PageVariableValue): boolean {
  if (value === null) return variable.type !== "field";
  switch (variable.type) {
    case "text":
      return typeof value === "string" && value.length <= TEXT_MAX;
    case "choice":
      return isChoice(value);
    case "number":
      return isNumber(value);
    case "boolean":
      return typeof value === "boolean";
    case "granularity":
      return typeof value === "string";
    case "field":
      return variable.choices.some((c) => c.field === value);
    case "list":
      return (
        Array.isArray(value) &&
        value.every((item) => (variable.itemType === "number" ? isNumber(item) : isChoice(item)))
      );
    case "date":
    case "date_range":
    case "comparison":
      return isKinded(value);
  }
}

type Written = { readonly value: PageVariableValue } | null;

/**
 * El valor que una celda del punto elegido le da a una variable; `null` si esa celda no sirve para
 * su tipo (no se escribe nada). Elegir otra vez lo ya elegido lo quita: en una lista sale ese
 * elemento, y en las demás la variable queda sin nada elegido. Una variable de campo no puede
 * quedar sin valor, así que ahí repetir no cambia nada.
 */
export function valueFromCell(variable: ViewVariable, cell: unknown): Written {
  const current = variable.value;
  const toggled = (value: PageVariableValue): Written =>
    sameValue(current, value) ? { value: null } : { value };
  switch (variable.type) {
    case "choice":
      return isChoice(cell) ? toggled(cell) : null;
    case "text":
      if (typeof cell === "string") return cell.length <= TEXT_MAX ? toggled(cell) : null;
      return isNumber(cell) || typeof cell === "boolean" ? toggled(String(cell)) : null;
    case "number":
      return isNumber(cell) ? toggled(cell) : null;
    case "boolean":
      return typeof cell === "boolean" ? toggled(cell) : null;
    case "date":
      return typeof cell === "string" && DATE.test(cell)
        ? toggled({ kind: "fixed", value: cell.slice(0, 10) })
        : null;
    case "field":
      return variable.choices.some((c) => c.field === cell) && typeof cell === "string"
        ? { value: cell }
        : null;
    case "list": {
      const item = variable.itemType === "number" ? isNumber(cell) : isChoice(cell);
      if (!item) return null;
      const list: readonly (string | number)[] = Array.isArray(current) ? current : [];
      const rest = list.filter((entry) => entry !== cell);
      if (rest.length < list.length) return { value: rest.length === 0 ? null : rest };
      return { value: [...list, cell as string | number] };
    }
    default:
      // Un rango, una comparación o una granularidad no salen de una celda.
      return null;
  }
}

export interface EventOutcome {
  /** Los valores que la persona eligió, por variable. */
  readonly changes: ReadonlyMap<string, PageVariableValue>;
  /** Las variables que vuelven al valor de la página: dejan además de recordarse. */
  readonly reset: readonly string[];
  /** La página que se abre y con qué; `null` si el evento no navega. */
  readonly open: { readonly slug: string; readonly pass: ReadonlyMap<string, PassValue> } | null;
  /** El evento quería abrir una página que no está en el espacio o no está publicada. */
  readonly missingTarget: boolean;
}

export interface EventInput {
  readonly interactions: readonly ViewInteraction[];
  readonly event: string;
  readonly detail: WidgetEventDetail;
  /** La forma principal del widget, para leer el punto elegido. */
  readonly result: WidgetResult | null;
  readonly variables: readonly ViewVariable[];
}

/** La celda de `field` en la fila elegida; `undefined` si no hay fila o no hay tal columna. */
function cellOf(result: WidgetResult | null, row: number | undefined, field: string): unknown {
  if (!result || row === undefined) return undefined;
  const column = result.columns.findIndex((c) => c.name === field);
  const cells = result.rows[row];
  return column < 0 || !cells ? undefined : (cells[column] ?? null);
}

/**
 * Resuelve un evento contra las interacciones del documento, en su orden: la que viene después
 * manda sobre la misma variable. Una navegación pasa los valores como quedan después del evento.
 */
export function resolveEvent(input: EventInput): EventOutcome {
  const { detail, result } = input;
  const byName = new Map(input.variables.map((v) => [v.name, v]));
  const changes = new Map<string, PageVariableValue>();
  const reset = new Set<string>();
  const set = (name: string, value: PageVariableValue) => {
    reset.delete(name);
    changes.set(name, value);
  };
  let open: EventOutcome["open"] = null;
  let missingTarget = false;
  const valueAfter = (name: string): PageVariableValue | undefined => {
    const variable = byName.get(name);
    if (!variable) return undefined;
    if (reset.has(name)) return variable.default;
    return changes.has(name) ? (changes.get(name) ?? null) : variable.value;
  };

  for (const action of input.interactions) {
    if (action.on !== input.event) continue;
    if (action.action === "set_variable") {
      const variable = byName.get(action.variable);
      if (!variable) continue;
      if (action.from === null) {
        if (detail.value !== undefined && fitsVariable(variable, detail.value)) {
          set(variable.name, detail.value);
        }
        continue;
      }
      const cell = cellOf(result, detail.row, action.from);
      const written = cell === undefined ? null : valueFromCell(variable, cell);
      if (written) set(variable.name, written.value);
    } else if (action.action === "clear_variables") {
      for (const name of action.variables) {
        if (!byName.has(name) || (detail.only && !detail.only.includes(name))) continue;
        changes.delete(name);
        reset.add(name);
      }
    } else if (action.slug === null) {
      missingTarget = true;
    } else {
      const pass = new Map<string, PassValue>();
      for (const [name, value] of Object.entries(action.pass)) {
        if (value.kind === "value") pass.set(name, value.value);
        else if (value.kind === "variable") {
          const current = valueAfter(value.name);
          if (current !== undefined) pass.set(name, current);
        } else {
          const cell = cellOf(result, detail.row, value.field);
          if (cell === null || ["string", "number", "boolean"].includes(typeof cell)) {
            pass.set(name, cell as string | number | boolean | null);
          }
        }
      }
      open = { slug: action.slug, pass };
    }
  }
  // Lo que queda igual que como estaba no es un cambio: no navega ni se recuerda.
  for (const [name, value] of changes) {
    const variable = byName.get(name);
    if (variable && sameValue(variable.value, value)) changes.delete(name);
  }
  return { changes, reset: [...reset].sort(), open, missingTarget };
}

/** Lo que un widget ve de sus eventos y de las variables que nombran (`WidgetInteractions`). */
export function widgetInteractionView(
  interactions: readonly ViewInteraction[],
  variables: readonly ViewVariable[],
): {
  events: Record<string, WidgetEventUse>;
  variables: Record<string, WidgetVariable>;
} {
  const events = new Map<string, { -readonly [K in keyof WidgetEventUse]: WidgetEventUse[K] }>();
  const named = new Set<string>();
  for (const action of interactions) {
    const use = events.get(action.on) ?? { writes: [], selects: [], clears: [], opens: false };
    events.set(action.on, use);
    if (action.action === "set_variable") {
      named.add(action.variable);
      if (action.from === null) use.writes = [...use.writes, action.variable];
      else use.selects = [...use.selects, action.variable];
    } else if (action.action === "clear_variables") {
      for (const name of action.variables) named.add(name);
      use.clears = [...use.clears, ...action.variables];
    } else {
      use.opens = true;
    }
  }
  const seen = variables
    .filter((v) => named.has(v.name))
    .map((v): [string, WidgetVariable] => [
      v.name,
      {
        name: v.name,
        label: v.label,
        type: v.type,
        itemType: v.itemType,
        value: v.value,
        isDefault: sameValue(v.value, v.default),
        choices: v.choices,
      },
    ]);
  return { events: Object.fromEntries(events), variables: Object.fromEntries(seen) };
}

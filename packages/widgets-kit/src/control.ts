/**
 * Lo que comparten los controles (tarea 17 de F2, ADR 0195): qué variable muestra un control,
 * cuándo dos valores son el mismo, las opciones que salen de sus datos y el valor que escribe al
 * elegir una. Es solo lógica, sin React: la prueban `control.test.ts` y cada control.
 *
 * Un control no recibe la página: lee la variable que nombra la interacción de su evento `change`
 * (`set_variable` sin `from`) y emite ese evento con el valor elegido. Qué variable se escribe, y
 * qué otras se limpian en el mismo clic (la cascada), lo dice el documento (ADR 0195, punto 3).
 */
import type { ChartPick } from "@mixto/charts";
import type { PageVariableType, PageVariableValue } from "@mixto/core";
import type {
  EventDeclaration,
  WidgetColumn,
  WidgetInteractions,
  WidgetResult,
  WidgetVariable,
} from "@mixto/widgets";
import { slotIndex } from "./numbers";

/** El evento que emite todo control al cambiar su valor. */
export const CHANGE_EVENT = "change";

/**
 * Cuántas opciones lee un control de sus datos. Las que pasan de aquí no se ofrecen y el control
 * lo dice (`truncated`): la forma de sus datos ya trae su propio tope de filas, y este es el de lo
 * que una persona puede recorrer en una lista, con búsqueda.
 */
export const CONTROL_OPTIONS_MAX = 500;

/** La variable que muestra un control: la primera que escribe su evento y que la página tiene. */
export function boundVariable(
  interactions: WidgetInteractions | undefined,
  event: string = CHANGE_EVENT,
): WidgetVariable | null {
  for (const name of interactions?.events[event]?.writes ?? []) {
    const variable = interactions?.variables[name];
    if (variable) return variable;
  }
  return null;
}

/** Si un tipo de variable es uno de los que el control sabe escribir. */
export const writesType = (variable: WidgetVariable | null, types: readonly PageVariableType[]) =>
  variable !== null && types.includes(variable.type);

const isPlain = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Si dos valores de variable son el mismo. Compara por contenido y sin mirar el orden de las
 * claves: un valor que llega por la dirección y uno escrito en el documento son objetos distintos.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => sameValue(item, b[i]))
    );
  }
  if (!isPlain(a) || !isPlain(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]))
  );
}

/** El valor de una opción: lo que se escribe en la variable al elegirla. */
export type OptionValue = string | number;

export interface ControlOption {
  readonly value: OptionValue;
  readonly label: string;
}

const NUMBER_TEXT = /^-?\d+(\.\d+)?$/;

/** Una celda como número: los decimales viajan como texto (ADR 0164). */
function numberOf(cell: unknown): number | null {
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : null;
  if (typeof cell === "string" && NUMBER_TEXT.test(cell)) return Number(cell);
  return null;
}

/** Una celda como texto de una opción: el de una variable `choice` mide de 1 a 200. */
function textOf(cell: unknown, max: number): string | null {
  const text =
    typeof cell === "string"
      ? cell
      : typeof cell === "number" || typeof cell === "boolean"
        ? String(cell)
        : null;
  return text !== null && text.length > 0 && text.length <= max ? text : null;
}

/**
 * El valor que una celda de los datos le da a la variable del control; `null` si no sirve para su
 * tipo (esa fila no se ofrece).
 */
export function optionValue(variable: WidgetVariable, cell: unknown): OptionValue | null {
  switch (variable.type) {
    case "choice":
      return textOf(cell, 200);
    case "text":
      return textOf(cell, 1000);
    case "number":
      return numberOf(cell);
    case "list":
      return variable.itemType === "number" ? numberOf(cell) : textOf(cell, 200);
    default:
      return null;
  }
}

export interface ControlChoices {
  readonly options: readonly ControlOption[];
  /** Había más opciones que `CONTROL_OPTIONS_MAX`, o los datos venían cortados. */
  readonly truncated: boolean;
}

type WriteOf = (column: WidgetColumn | undefined) => (value: unknown) => string;

/**
 * Las opciones de un control. Una variable de campo trae las suyas en el documento; las demás
 * salen de los datos del control: el valor, de la ranura `value`, y lo que se lee, de la ranura
 * `label` si la tiene (si no, el mismo valor escrito con la función de formato). Una opción
 * repetida se ofrece una vez, y la fila del «resto» no se ofrece: no es un valor.
 */
export function controlChoices(
  variable: WidgetVariable,
  result: WidgetResult | null | undefined,
  write: WriteOf,
): ControlChoices {
  if (variable.type === "field") {
    return {
      options: variable.choices.map((c) => ({ value: c.field, label: c.label })),
      truncated: false,
    };
  }
  if (!result) return { options: [], truncated: false };
  const valueAt = slotIndex(result, "value");
  if (valueAt < 0) return { options: [], truncated: false };
  const labelAt = slotIndex(result, "label");
  const writeLabel = write(result.columns[labelAt < 0 ? valueAt : labelAt]);
  const options: ControlOption[] = [];
  const seen = new Set<OptionValue>();
  let truncated = result.truncated;
  for (const [i, row] of result.rows.entries()) {
    if (i === result.restRow) continue;
    const value = optionValue(variable, row[valueAt]);
    if (value === null || seen.has(value)) continue;
    if (options.length === CONTROL_OPTIONS_MAX) {
      truncated = true;
      break;
    }
    seen.add(value);
    options.push({ value, label: writeLabel(row[labelAt < 0 ? valueAt : labelAt]) });
  }
  return { options, truncated };
}

/** Lo elegido hoy, como lista: los elementos de una lista, o el valor suelto. */
export function chosenValues(variable: WidgetVariable): readonly unknown[] {
  const value = variable.value;
  if (value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * El valor que queda al elegir una opción. En una lista, elegir lo ya elegido lo quita, y una lista
 * vacía queda sin nada elegido (`null`: el filtro no se aplica). En las demás, la opción elegida;
 * `null` es «todas».
 */
export function pickValue(variable: WidgetVariable, picked: OptionValue | null): PageVariableValue {
  if (variable.type !== "list") return picked;
  if (picked === null) return null;
  const chosen = chosenValues(variable).filter(
    (item): item is OptionValue => typeof item === "string" || typeof item === "number",
  );
  const next = chosen.includes(picked)
    ? chosen.filter((item) => item !== picked)
    : [...chosen, picked];
  return next.length === 0 ? null : next;
}

/** Un texto sin mayúsculas ni tildes, para buscar como lo haría una persona. */
const folded = (text: string, locale: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase(locale);

/** Las opciones cuyo texto contiene lo buscado, sin mirar mayúsculas ni tildes. */
export function searchOptions(
  options: readonly ControlOption[],
  query: string,
  locale: string,
): readonly ControlOption[] {
  const wanted = folded(query.trim(), locale);
  if (wanted === "") return options;
  return options.filter((option) => folded(option.label, locale).includes(wanted));
}

// ── La selección desde un indicador ───────────────────────────────────────────────────

/** El evento de un widget que se elige con un toque: trae el punto y el nombre de lo elegido. */
export const SELECT_EVENT = "select";

/** Lo que necesita un widget para que una parte suya se pueda elegir. */
export interface PointSelection {
  /**
   * Emite el evento con la fila del punto y, como valor, el nombre de lo elegido. Sin `value` va
   * solo la fila: es lo que emite un gráfico cuando se eligió una categoría entera, sin serie
   * (ADR 0205).
   */
  readonly pick: (row: number, value?: string) => void;
  /**
   * Si lo elegido es lo que hoy muestra la página: alguna variable de campo que el evento escribe
   * vale ese nombre. Así la persona ve cuál de los indicadores está mirando el resto de la página.
   */
  readonly isChosen: (value: string) => boolean;
}

/**
 * Cómo se elige una parte de un widget, o `null` si el documento no le da interacciones a ese
 * evento: entonces no hay nada que tocar y el widget se dibuja como siempre, sin botón.
 */
export function pointSelection(
  interactions: WidgetInteractions | undefined,
  event: string = SELECT_EVENT,
): PointSelection | null {
  const use = interactions?.events[event];
  if (!interactions || !use) return null;
  const fields = use.writes
    .map((name) => interactions.variables[name])
    .filter((variable): variable is WidgetVariable => variable?.type === "field");
  return {
    pick: (row, value) => interactions.emit(event, value === undefined ? { row } : { row, value }),
    isChosen: (value) => fields.some((variable) => variable.value === value),
  };
}

/**
 * El clic en un punto de un gráfico, emitido como `select` (ADR 0205): un punto va con su fila y,
 * como valor, el nombre del campo que dibuja su serie (`fieldOf`); una categoría entera
 * (`series: null`) va solo con su fila. Sin selección no hay quien escuche: `undefined`, y el
 * gráfico no escucha clics.
 */
export function chartPicks(
  selection: PointSelection | null,
  fieldOf: (series: number) => string | undefined,
): ((pick: ChartPick) => void) | undefined {
  if (!selection) return undefined;
  return ({ row, series }) => selection.pick(row, series === null ? undefined : fieldOf(series));
}

/**
 * El botón de una parte que se elige. Es su nombre, y su área de toque cubre la parte entera (la
 * caja que lo contiene lleva `relative`): así se toca la cifra, pero el lector de pantalla lee un
 * solo botón con el nombre, y `aria-pressed` dice si es la elegida. La elegida se marca con el
 * subrayado del color primario del tema, no solo con el color del texto.
 */
export const PICK_TARGET =
  "m-0 cursor-pointer appearance-none border-0 bg-transparent p-0 text-left text-inherit after:absolute after:inset-0 after:content-[''] aria-pressed:text-foreground aria-pressed:underline aria-pressed:decoration-primary aria-pressed:underline-offset-(--spacing)";

/**
 * La declaración del evento `select` en un tipo (`versions[n].events`): trae el punto y, como valor,
 * el nombre de lo elegido, que escribe una variable de campo (el selector de métrica de otro
 * widget). La comparten los indicadores desde su versión 2.
 */
export const SELECT_EVENT_DECLARATION: EventDeclaration = {
  label: { es: "Al tocar", en: "On tap" },
  point: true,
  value: ["field"],
};

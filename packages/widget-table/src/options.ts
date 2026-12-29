/**
 * Las opciones de la tabla, leídas en el navegador sin Zod. Las listas son las mismas que usa el
 * esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo (ADR 0173 y 0191).
 */
import {
  ABBREVIATE,
  type Abbreviate,
  ACCENTS,
  type Accent,
  choice,
  decimalsOf,
  FORMATS,
  type FormatChoice,
  flag,
  GOOD_WHEN,
  type GoodWhen,
  option,
} from "@mixto/widgets-kit/choices";

/** Tope de columnas de una tabla: el `max` de la ranura `columns`. */
export const MAX_COLUMNS = 30;
/** Largo máximo del nombre que la persona le pone a una columna. */
export const MAX_LABEL_LENGTH = 60;
/** Tope de reglas de formato condicional de una columna. */
export const MAX_RULES = 4;
/** Filas por página: lo menos y lo más que se puede pedir. */
export const MIN_PAGE_SIZE = 5;
export const MAX_PAGE_SIZE = 500;
export const DEFAULT_PAGE_SIZE = 25;

/**
 * Cómo se dibuja una celda. `auto`: el valor escrito. `bar`: el valor y una barra contra el mayor
 * de su columna. `change`: la variación frente a su medida de comparación. `link`: un enlace.
 * `trend`: el minigráfico de la fila (forma adicional `trend`).
 */
export const DISPLAYS_V1 = ["auto", "bar", "change", "link", "trend"] as const;
/** Desde la versión 3 (ADR 0243): `status`, el valor como estado, y `progress`, cuánto se avanzó. */
export const DISPLAYS_V3 = [...DISPLAYS_V1, "status", "progress"] as const;
/** Since version 5 (ADR 0296): `tile` and `avatar`, a name with its mark. */
export const DISPLAYS = [...DISPLAYS_V3, "tile", "avatar"] as const;
export type Display = (typeof DISPLAYS)[number];

/** El tono de un estado: los de estado del tema, o ninguno. */
export const MARK_TONES = ["neutral", "success", "warning", "danger"] as const;
export type MarkTone = (typeof MARK_TONES)[number];

/** Los íconos que puede llevar un estado: una lista cerrada del juego de la app. */
export const MARK_ICONS = [
  "dot",
  "check",
  "success",
  "alert",
  "danger",
  "clock",
  "info",
  "minus",
  "arrowUp",
  "arrowDown",
  "lock",
  "close",
] as const;
export type MarkIcon = (typeof MARK_ICONS)[number];

/** Tope de valores con estado propio de una columna, y el largo de cada uno. */
export const MAX_MARKS = 30;
export const MAX_MARK_LENGTH = 200;

/** Hacia dónde se alinea. `auto`: los números a la derecha, lo demás a la izquierda. */
export const ALIGNS = ["auto", "start", "end"] as const;
export type Align = (typeof ALIGNS)[number];

/** Cuándo se cumple una regla de formato condicional, frente a su valor. */
export const RULE_WHEN = ["above", "atLeast", "below", "atMost"] as const;
export type RuleWhen = (typeof RULE_WHEN)[number];

/** El tono que pone una regla: un color de estado del tema, nunca uno libre. */
export const RULE_TONES = ["success", "warning", "danger"] as const;
export type RuleTone = (typeof RULE_TONES)[number];

/** Cómo se recorren las filas: todas con desplazamiento (solo se dibujan las visibles) o por páginas. */
export const ROW_MODES = ["scroll", "pages"] as const;
export type RowMode = (typeof ROW_MODES)[number];

/** El alto máximo de la zona que se desplaza. */
export const HEIGHTS = ["short", "medium", "tall"] as const;
export type Height = (typeof HEIGHTS)[number];

/** La tabla en teléfono (D4): una tarjeta por fila, o la tabla con la primera columna fija. */
export const PHONE_MODES = ["cards", "pinned"] as const;
export type PhoneMode = (typeof PHONE_MODES)[number];

export interface Rule {
  readonly when: RuleWhen;
  readonly value: number;
  readonly tone: RuleTone;
}

/** Cómo se ve un valor exacto de una columna de estados: lo elige quien arma la página. */
export interface Mark {
  /** El valor como viene en los datos; vacío, lo que falta. */
  readonly value: string;
  readonly tone: MarkTone;
  readonly icon: MarkIcon;
}

/** Lo que la persona ajusta de una columna. Van en el orden de la ranura `columns`. */
export interface ColumnOptions {
  /** Su nombre. Vacío: el de su campo. */
  readonly label: string;
  readonly format: FormatChoice;
  /** `null`: los de la columna del dataset. */
  readonly decimals: number | null;
  readonly display: Display;
  readonly align: Align;
  /** Con qué campo de la ranura `against` se compara (su lugar). `null`: con ninguno. */
  readonly against: number | null;
  readonly goodWhen: GoodWhen;
  /** El color de la barra y del minigráfico, dentro de la paleta del tema. */
  readonly accent: Accent;
  /** El formato condicional: gana la primera regla que se cumple. */
  readonly rules: readonly Rule[];
  /** Parte escondida; quien mira la puede mostrar si la tabla deja elegir columnas. */
  readonly hidden: boolean;
  /** Los estados de `status`, por valor; lo que no está usa las reglas, o queda sin tono. */
  readonly marks: readonly Mark[];
  /** En `progress` sin comparación: el valor que es 100 %. `null`: 1 (el dato ya es una fracción). */
  readonly full: number | null;
}

export const DEFAULT_COLUMN: ColumnOptions = {
  label: "",
  format: "auto",
  decimals: null,
  display: "auto",
  align: "auto",
  against: null,
  goodWhen: "up",
  accent: "chart1",
  rules: [],
  hidden: false,
  marks: [],
  full: null,
};

export interface TableOptions {
  readonly columns: readonly ColumnOptions[];
  readonly abbreviate: Abbreviate;
  readonly rows: RowMode;
  readonly pageSize: number;
  readonly height: Height;
  readonly phone: PhoneMode;
  /** La primera columna queda a la vista al desplazarse de lado. */
  readonly pinFirst: boolean;
  /** Quien mira puede ordenar por una columna. */
  readonly sortable: boolean;
  /** La fila de totales, si la página trae la forma adicional `totals`. */
  readonly showTotals: boolean;
  /** Each column's name carries the icon of what it holds. */
  readonly headerIcons: boolean;
  /** Quien mira puede esconder y mostrar columnas. */
  readonly chooseColumns: boolean;
  /** Los grupos parten abiertos. */
  readonly expanded: boolean;
  /** Quien mira puede buscar en las filas. */
  readonly search: boolean;
  /** Quien mira puede filtrar por columna. */
  readonly columnFilters: boolean;
  /** Quien mira puede elegir filas. */
  readonly selectable: boolean;
  /** La primera columna de medida sin otra forma pedida lleva su barra. */
  readonly bars: boolean;
  /** Las cifras comparadas con otro período dicen cuánto cambiaron. */
  readonly showChange: boolean;
  /** Decir con qué fechas se compara, y juzgar el cambio con el período sin terminar. */
  readonly showPeriods: boolean;
  readonly judgeOpenPeriod: boolean;
}

export const DEFAULT_OPTIONS: TableOptions = {
  columns: [],
  // En una tabla se comparan cifras entre filas: enteras, no abreviadas.
  abbreviate: "never",
  rows: "scroll",
  pageSize: DEFAULT_PAGE_SIZE,
  height: "medium",
  phone: "cards",
  pinFirst: true,
  sortable: true,
  showTotals: true,
  headerIcons: true,
  chooseColumns: true,
  expanded: false,
  search: true,
  columnFilters: true,
  selectable: true,
  bars: true,
  showChange: true,
  showPeriods: true,
  judgeOpenPeriod: false,
};

const text = (value: unknown, fallback: string) => (typeof value === "string" ? value : fallback);

function whole(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
    ? value
    : null;
}

function readRule(given: unknown): Rule | null {
  const value = option(given, "value");
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return {
    when: choice(RULE_WHEN, option(given, "when"), "above"),
    value,
    tone: choice(RULE_TONES, option(given, "tone"), "success"),
  };
}

function readMark(given: unknown): Mark | null {
  const value = option(given, "value");
  if (typeof value !== "string" || value.length > MAX_MARK_LENGTH) return null;
  return {
    value,
    tone: choice(MARK_TONES, option(given, "tone"), "neutral"),
    icon: choice(MARK_ICONS, option(given, "icon"), "dot"),
  };
}

function readColumn(given: unknown): ColumnOptions {
  const rules = option(given, "rules");
  const marks = option(given, "marks");
  const full = option(given, "full");
  return {
    label: text(option(given, "label"), DEFAULT_COLUMN.label),
    format: choice(FORMATS, option(given, "format"), DEFAULT_COLUMN.format),
    decimals: decimalsOf(option(given, "decimals")),
    display: choice(DISPLAYS, option(given, "display"), DEFAULT_COLUMN.display),
    align: choice(ALIGNS, option(given, "align"), DEFAULT_COLUMN.align),
    against: whole(option(given, "against"), 0, MAX_COLUMNS - 1),
    goodWhen: choice(GOOD_WHEN, option(given, "goodWhen"), DEFAULT_COLUMN.goodWhen),
    accent: choice(ACCENTS, option(given, "accent"), DEFAULT_COLUMN.accent),
    rules: Array.isArray(rules)
      ? rules.slice(0, MAX_RULES).flatMap((rule) => readRule(rule) ?? [])
      : DEFAULT_COLUMN.rules,
    hidden: flag(option(given, "hidden"), DEFAULT_COLUMN.hidden),
    marks: Array.isArray(marks)
      ? marks.slice(0, MAX_MARKS).flatMap((mark) => readMark(mark) ?? [])
      : DEFAULT_COLUMN.marks,
    full: typeof full === "number" && Number.isFinite(full) && full > 0 ? full : null,
  };
}

/** Las opciones que el visor entrega ya validadas, con su valor de fábrica si algo faltara. */
export function readOptions(options: unknown): TableOptions {
  const columns = option(options, "columns");
  return {
    columns: Array.isArray(columns)
      ? columns.slice(0, MAX_COLUMNS).map(readColumn)
      : DEFAULT_OPTIONS.columns,
    abbreviate: choice(ABBREVIATE, option(options, "abbreviate"), DEFAULT_OPTIONS.abbreviate),
    rows: choice(ROW_MODES, option(options, "rows"), DEFAULT_OPTIONS.rows),
    pageSize:
      whole(option(options, "pageSize"), MIN_PAGE_SIZE, MAX_PAGE_SIZE) ?? DEFAULT_OPTIONS.pageSize,
    height: choice(HEIGHTS, option(options, "height"), DEFAULT_OPTIONS.height),
    phone: choice(PHONE_MODES, option(options, "phone"), DEFAULT_OPTIONS.phone),
    pinFirst: flag(option(options, "pinFirst"), DEFAULT_OPTIONS.pinFirst),
    sortable: flag(option(options, "sortable"), DEFAULT_OPTIONS.sortable),
    showTotals: flag(option(options, "showTotals"), DEFAULT_OPTIONS.showTotals),
    headerIcons: flag(option(options, "headerIcons"), DEFAULT_OPTIONS.headerIcons),
    chooseColumns: flag(option(options, "chooseColumns"), DEFAULT_OPTIONS.chooseColumns),
    expanded: flag(option(options, "expanded"), DEFAULT_OPTIONS.expanded),
    search: flag(option(options, "search"), DEFAULT_OPTIONS.search),
    columnFilters: flag(option(options, "columnFilters"), DEFAULT_OPTIONS.columnFilters),
    selectable: flag(option(options, "selectable"), DEFAULT_OPTIONS.selectable),
    bars: flag(option(options, "bars"), DEFAULT_OPTIONS.bars),
    showChange: flag(option(options, "showChange"), DEFAULT_OPTIONS.showChange),
    showPeriods: flag(option(options, "showPeriods"), DEFAULT_OPTIONS.showPeriods),
    judgeOpenPeriod: flag(option(options, "judgeOpenPeriod"), DEFAULT_OPTIONS.judgeOpenPeriod),
  };
}

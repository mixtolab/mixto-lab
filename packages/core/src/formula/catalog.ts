/**
 * El catálogo de funciones de las fórmulas (ADR 0228, punto 6). Cada entrada dice cómo se escribe,
 * qué argumentos admite, qué entrega y cómo se calcula en el servidor. Sumar una función es sumar
 * una entrada aquí, su ayuda en los idiomas y sus casos de prueba.
 *
 * El significado de una función que ya salió no cambia: si hace falta otro, va con otro nombre. Las
 * partes de una fecha son las del calendario; las de un año fiscal van con nombre propio (F3 31).
 */
import { AppError } from "../errors";
import type { ZoneClock } from "../zone-clock";
import {
  addPeriods,
  clockReading,
  dateOf,
  daysIntoWeek,
  FORMULA_PERIODS,
  type FormulaPeriod,
  partsOf,
  periodStart,
  periodsBetween,
} from "./dates";
import { letterCount } from "./nodes";
import {
  add,
  compareNumbers,
  divide,
  type Exact,
  exactOfFloat,
  finite,
  isExact,
  multiply,
  negate,
  round,
  toFloat,
} from "./numbers";

/** Los tipos de una fórmula son los de las columnas (`DATASET_COLUMN_TYPES`). */
export type FormulaType =
  | "text"
  | "integer"
  | "decimal"
  | "float"
  | "boolean"
  | "date"
  | "datetime"
  | "time"
  | "json"
  | "binary";

/**
 * De qué depende un valor: de nada (`value`), de la fila (`row`), del grupo (`total`), o de las
 * demás filas de la respuesta (`result`). Dice también dónde se puede calcular (ADR 0228, punto 3).
 */
export type FormulaLevel = "value" | "row" | "total" | "result";

/** Un valor mientras se calcula. Fechas y horas son su texto; `null` es vacío. */
export type FormulaValue = Exact | number | string | boolean | null;

/** Lo que sale de la configuración, nunca de la fórmula. */
export interface FormulaSettings {
  /** El reloj de la zona del modelo o del espacio. */
  readonly zone: ZoneClock;
  /** El primer día de la semana: 1 lunes … 7 domingo. */
  readonly weekStart: number;
  /** El día de hoy en esa zona, resuelto una sola vez por pregunta. */
  readonly today: string;
}

/** Qué se pide de un argumento. */
export type ArgumentRule =
  /** Entero, decimal o aproximado. */
  | "number"
  | "text"
  | "boolean"
  /** Una fecha o un `datetime`, del que se toma el día. */
  | "day"
  | "datetime"
  /** Cualquier tipo. */
  | "any"
  /** Cualquier tipo, el mismo en todos los argumentos con esta regla; los números se mezclan. */
  | "same"
  /** Lo mismo, con un tipo que tiene orden estable en toda fuente: el texto no. */
  | "ordered"
  /** Un entero escrito, con o sin signo. */
  | "places"
  /** El nombre de un período, escrito: `"month"`. */
  | "period"
  /** Una tabla del modelo; en un dataset no se escribe. */
  | "table"
  /** Una columna por la que está cortada la respuesta. */
  | "cut";

export type FormulaFamily = "condition" | "number" | "text" | "date" | "summary" | "context";

interface BaseFunction {
  /** Como se guarda. */
  readonly id: string;
  /** Como se escribe: un nombre en mayúsculas o un signo. */
  readonly text: string;
  readonly family: FormulaFamily;
  /** Las reglas de los argumentos, en orden. Si hay más argumentos, sigue valiendo `rest`. */
  readonly args: readonly ArgumentRule[];
  readonly rest?: readonly ArgumentRule[];
  readonly minimum: number;
  readonly result: FormulaType | "same" | "sum" | "average";
}

export interface ScalarFunction extends BaseFunction {
  readonly use: "scalar";
  /**
   * Un argumento se pide solo si hace falta: `IF` no calcula el camino que no toma. `type` es el tipo
   * del primero, según la revisión: una fecha con hora viaja como texto y por su valor no se distingue.
   */
  readonly run: (
    args: readonly (() => FormulaValue)[],
    settings: FormulaSettings,
    type: FormulaType,
  ) => FormulaValue;
}
/** Resume muchas filas en un valor. Lo calcula la fuente, la copia o el motor de forma. */
export interface SummaryFunction extends BaseFunction {
  readonly use: "summary";
}
/** Mira más que su grupo. Su valor lo trae quien arma la respuesta. */
export interface ContextFunction extends BaseFunction {
  readonly use: "context";
}
export type FormulaFunction = ScalarFunction | SummaryFunction | ContextFunction;

// ── Ayudas del cálculo ─────────────────────────────────────────────────────────────────

/** Tope de un texto armado por una fórmula: `REPLACE` anidado puede crecer sin fin. */
export const FORMULA_MAX_RESULT_TEXT = 100_000;

function wrongValue(): AppError {
  // No lleva el valor: puede ser un dato del cliente.
  return new AppError("internal", "A formula value does not match its checked type");
}
/** `letters` solo se cuenta si hace falta: un texto nunca tiene más letras que unidades. */
function boundedText(units: number, letters: () => number): void {
  if (units > FORMULA_MAX_RESULT_TEXT && letters() > FORMULA_MAX_RESULT_TEXT) {
    throw new AppError("validation_failed", "A text built by the formula is too long", {
      details: { reason: "text_too_long" },
    });
  }
}

const asNumber = (value: FormulaValue): Exact | number => {
  if (typeof value === "number" || (typeof value === "object" && value !== null)) return value;
  throw wrongValue();
};
const asText = (value: FormulaValue): string => {
  if (typeof value === "string") return value;
  throw wrongValue();
};
const asBoolean = (value: FormulaValue): boolean => {
  if (typeof value === "boolean") return value;
  throw wrongValue();
};
/** El número exacto. Un aproximado, por sus 15 cifras: `0.3 / 0.1` es 3 en toda función. */
const asExact = (value: FormulaValue): Exact => {
  const number = asNumber(value);
  return isExact(number) ? number : exactOfFloat(number);
};
/** Una cantidad, sin sus decimales: cuántas letras, cuántos meses. Una enorme es infinita. */
const asCount = (value: FormulaValue): number => {
  const { n, d } = asExact(value);
  return Number(n / d);
};
/** Un número que tiene que ser entero: `NaN` si tiene decimales. */
const asWhole = (value: FormulaValue): number => {
  const { n, d } = asExact(value);
  return n % d === 0n ? Number(n / d) : Number.NaN;
};
const whole = (value: number): Exact => ({ n: BigInt(value), d: 1n, scale: 0 });
const periodOf = (value: FormulaValue): FormulaPeriod => {
  const found = FORMULA_PERIODS.find((period) => period === value);
  if (found === undefined) throw wrongValue();
  return found;
};

/** Calcula con todos los argumentos; si falta uno, el resultado es vacío. */
const strict =
  (
    run: (
      args: readonly NonNullable<FormulaValue>[],
      settings: FormulaSettings,
      type: FormulaType,
    ) => FormulaValue,
  ): ScalarFunction["run"] =>
  (args, settings, type) => {
    const values: NonNullable<FormulaValue>[] = [];
    for (const arg of args) {
      const value = arg();
      if (value === null) return null;
      values.push(value);
    }
    return run(values, settings, type);
  };

type Args = readonly NonNullable<FormulaValue>[];
/** El argumento `i`. La revisión ya contó cuántos hay. */
const at = (args: Args, i: number): NonNullable<FormulaValue> => {
  const value = args[i];
  if (value === undefined) throw wrongValue();
  return value;
};

const arithmetic = (
  exact: (a: Exact, b: Exact) => Exact | null,
  float: (a: number, b: number) => number | null,
) =>
  strict((args) => {
    const [a, b] = [asNumber(at(args, 0)), asNumber(at(args, 1))];
    if (isExact(a) && isExact(b)) return exact(a, b);
    const [x, y] = [toFloat(a), toFloat(b)];
    return x === null || y === null ? null : float(x, y);
  });

/** Menor, igual o mayor, entre dos valores del mismo tipo. */
export function compareValues(a: NonNullable<FormulaValue>, b: NonNullable<FormulaValue>): number {
  if (typeof a === "string" && typeof b === "string") {
    if (a === b) return 0;
    // Un instante y una hora de reloj no se comparan (ADR 0225, punto 3.8).
    const instant = a.length > 10 && a.endsWith("Z");
    if (instant !== (b.length > 10 && b.endsWith("Z"))) {
      throw new AppError("validation_failed", "The formula compares a local time with an instant", {
        details: { reason: "date_type_mismatch" },
      });
    }
    // Sin su `Z`: con ella, `…00.5Z` quedaría antes que `…00Z`.
    const [x, y] = instant ? [a.slice(0, -1), b.slice(0, -1)] : [a, b];
    return x < y ? -1 : 1;
  }
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return compareNumbers(asNumber(a), asNumber(b));
}
/** Iguales. El texto, letra por letra: una letra final `Z` no lo hace un instante. */
const sameValue = (
  a: NonNullable<FormulaValue>,
  b: NonNullable<FormulaValue>,
  type: FormulaType,
): boolean => (type === "text" ? a === b : compareValues(a, b) === 0);

const comparison = (test: (order: number) => boolean) =>
  strict((args) => test(compareValues(at(args, 0), at(args, 1))));
const equality = (wanted: boolean) =>
  strict((args, _settings, type) => sameValue(at(args, 0), at(args, 1), type) === wanted);

const rounding = (how: "down" | "up") => strict((args) => round(asExact(at(args, 0)), 0, how));
const letters = (text: string): string[] => Array.from(text);

/** Calcula con el día de sus primeros argumentos; si uno no tiene día, el resultado es vacío. */
const onDays = (
  run: (days: readonly [string, string], args: Args, settings: FormulaSettings) => FormulaValue,
  dates: 1 | 2 = 1,
) =>
  strict((args, settings) => {
    const day = (i: number): string | null => {
      const text = asText(at(args, i));
      return text.length === 10 ? text : (clockReading(text, settings.zone)?.date ?? null);
    };
    const first = day(0);
    const second = dates === 2 ? day(1) : first;
    return first === null || second === null ? null : run([first, second], args, settings);
  });
const datePart = (part: (date: string, settings: FormulaSettings) => number) =>
  onDays(([day], _args, settings) => whole(part(day, settings)));

/** `AND` y `OR`: lo que decide gana aunque falte otro dato; si nada decide y falta uno, vacío. */
const logical =
  (decides: boolean) =>
  (args: readonly (() => FormulaValue)[]): FormulaValue => {
    let missing = false;
    for (const arg of args) {
      const value = arg();
      if (value === null) missing = true;
      else if (asBoolean(value) === decides) return decides;
    }
    return missing ? null : !decides;
  };

// ── Las funciones ──────────────────────────────────────────────────────────────────────

const scalar = (
  id: string,
  text: string,
  family: FormulaFamily,
  args: readonly ArgumentRule[],
  result: BaseFunction["result"],
  run: ScalarFunction["run"],
  more: { readonly minimum?: number; readonly rest?: readonly ArgumentRule[] } = {},
): ScalarFunction => ({
  use: "scalar",
  id,
  text,
  family,
  args,
  result,
  run,
  minimum: more.minimum ?? args.length,
  ...(more.rest ? { rest: more.rest } : {}),
});
const summary = (
  text: string,
  args: readonly ArgumentRule[],
  result: BaseFunction["result"],
  minimum = 1,
): SummaryFunction => ({
  use: "summary",
  id: text.toLowerCase(),
  text,
  family: "summary",
  args,
  result,
  minimum,
});
const context = (
  text: string,
  args: readonly ArgumentRule[],
  result: BaseFunction["result"],
  rest?: readonly ArgumentRule[],
): ContextFunction => ({
  use: "context",
  id: text.toLowerCase(),
  text,
  family: "context",
  args,
  result,
  minimum: 1,
  ...(rest ? { rest } : {}),
});

const pick = (args: readonly (() => FormulaValue)[], i: number): FormulaValue =>
  args[i]?.() ?? null;

const FUNCTIONS: readonly FormulaFunction[] = [
  // Cuentas y comparaciones
  scalar(
    "add",
    "+",
    "number",
    ["number", "number"],
    "sum",
    arithmetic(add, (a, b) => finite(a + b)),
  ),
  scalar(
    "subtract",
    "-",
    "number",
    ["number", "number"],
    "sum",
    arithmetic(
      (a, b) => add(a, negate(b)),
      (a, b) => finite(a - b),
    ),
  ),
  scalar(
    "multiply",
    "*",
    "number",
    ["number", "number"],
    "sum",
    arithmetic(multiply, (a, b) => finite(a * b)),
  ),
  scalar(
    "divide",
    "/",
    "number",
    ["number", "number"],
    "float",
    arithmetic(divide, (a, b) => (b === 0 ? null : finite(a / b))),
  ),
  scalar(
    "negate",
    "-",
    "number",
    ["number"],
    "sum",
    strict((args) => {
      const value = asNumber(at(args, 0));
      return isExact(value) ? negate(value) : finite(-value);
    }),
  ),
  scalar("equal", "=", "condition", ["same", "same"], "boolean", equality(true)),
  scalar("not_equal", "<>", "condition", ["same", "same"], "boolean", equality(false)),
  scalar(
    "less",
    "<",
    "condition",
    ["ordered", "ordered"],
    "boolean",
    comparison((o) => o < 0),
  ),
  scalar(
    "less_or_equal",
    "<=",
    "condition",
    ["ordered", "ordered"],
    "boolean",
    comparison((o) => o <= 0),
  ),
  scalar(
    "greater",
    ">",
    "condition",
    ["ordered", "ordered"],
    "boolean",
    comparison((o) => o > 0),
  ),
  scalar(
    "greater_or_equal",
    ">=",
    "condition",
    ["ordered", "ordered"],
    "boolean",
    comparison((o) => o >= 0),
  ),
  scalar(
    "concat",
    "&",
    "text",
    ["text", "text"],
    "text",
    strict((args) => {
      const [a, b] = [asText(at(args, 0)), asText(at(args, 1))];
      boundedText(a.length + b.length, () => letterCount(a) + letterCount(b));
      return a + b;
    }),
  ),

  // Condición
  scalar(
    "if",
    "IF",
    "condition",
    ["boolean", "same", "same"],
    "same",
    (args) => pick(args, pick(args, 0) === true ? 1 : 2),
    { minimum: 2 },
  ),
  scalar(
    "case",
    "CASE",
    "condition",
    ["boolean", "same"],
    "same",
    (args) => {
      // Parejas de condición y valor; uno solo al final es lo que vale si ninguna se cumple.
      const pairs = Math.floor(args.length / 2);
      for (let i = 0; i < pairs; i += 1)
        if (pick(args, 2 * i) === true) return pick(args, 2 * i + 1);
      return args.length % 2 === 1 ? pick(args, args.length - 1) : null;
    },
    { rest: ["boolean", "same"] },
  ),
  scalar(
    "ifempty",
    "IFEMPTY",
    "condition",
    ["same", "same"],
    "same",
    (args) => pick(args, 0) ?? pick(args, 1),
  ),
  scalar("isempty", "ISEMPTY", "condition", ["any"], "boolean", (args) => pick(args, 0) === null),
  scalar(
    "in",
    "IN",
    "condition",
    ["same", "same"],
    "boolean",
    (args, _settings, type) => {
      const value = pick(args, 0);
      if (value === null) return null;
      let missing = false;
      for (let i = 1; i < args.length; i += 1) {
        const other = pick(args, i);
        if (other === null) missing = true;
        else if (sameValue(value, other, type)) return true;
      }
      return missing ? null : false;
    },
    { rest: ["same"] },
  ),
  scalar("and", "AND", "condition", ["boolean", "boolean"], "boolean", logical(false), {
    rest: ["boolean"],
  }),
  scalar("or", "OR", "condition", ["boolean", "boolean"], "boolean", logical(true), {
    rest: ["boolean"],
  }),
  scalar(
    "not",
    "NOT",
    "condition",
    ["boolean"],
    "boolean",
    strict((args) => !asBoolean(at(args, 0))),
  ),

  // Número
  scalar(
    "abs",
    "ABS",
    "number",
    ["number"],
    "sum",
    strict((args) => {
      const value = asNumber(at(args, 0));
      return isExact(value) ? (value.n < 0n ? negate(value) : value) : Math.abs(value);
    }),
  ),
  scalar(
    "round",
    "ROUND",
    "number",
    ["number", "places"],
    "decimal",
    strict((args) => round(asExact(at(args, 0)), asCount(at(args, 1)))),
  ),
  scalar("floor", "FLOOR", "number", ["number"], "decimal", rounding("down")),
  scalar("ceiling", "CEILING", "number", ["number"], "decimal", rounding("up")),

  // Texto. Se cuenta por caracteres, no por unidades de JavaScript ni bytes.
  scalar(
    "len",
    "LEN",
    "text",
    ["text"],
    "integer",
    strict((args) => whole(letterCount(asText(at(args, 0))))),
  ),
  scalar(
    "left",
    "LEFT",
    "text",
    ["text", "number"],
    "text",
    strict((args) =>
      letters(asText(at(args, 0)))
        .slice(0, Math.max(0, asCount(at(args, 1))))
        .join(""),
    ),
  ),
  scalar(
    "right",
    "RIGHT",
    "text",
    ["text", "number"],
    "text",
    strict((args) => {
      const all = letters(asText(at(args, 0)));
      return all.slice(Math.max(0, all.length - Math.max(0, asCount(at(args, 1))))).join("");
    }),
  ),
  scalar(
    "mid",
    "MID",
    "text",
    ["text", "number", "number"],
    "text",
    strict((args) => {
      // La primera letra es la 1. Un comienzo antes de ella cuenta como 1.
      const start = Math.max(1, asCount(at(args, 1))) - 1;
      const count = Math.max(0, asCount(at(args, 2)));
      return letters(asText(at(args, 0)))
        .slice(start, start + count)
        .join("");
    }),
  ),
  scalar(
    "trim",
    "TRIM",
    "text",
    ["text"],
    "text",
    // Solo el espacio común, en las orillas: es lo que hace toda fuente.
    strict((args) => {
      const text = asText(at(args, 0));
      let [from, to] = [0, text.length];
      while (from < to && text[from] === " ") from += 1;
      while (to > from && text[to - 1] === " ") to -= 1;
      return text.slice(from, to);
    }),
  ),
  scalar(
    "upper",
    "UPPER",
    "text",
    ["text"],
    "text",
    strict((args) => asText(at(args, 0)).toUpperCase()),
  ),
  scalar(
    "lower",
    "LOWER",
    "text",
    ["text"],
    "text",
    strict((args) => asText(at(args, 0)).toLowerCase()),
  ),
  scalar(
    "contains",
    "CONTAINS",
    "text",
    ["text", "text"],
    "boolean",
    strict((args) => asText(at(args, 0)).includes(asText(at(args, 1)))),
  ),
  scalar(
    "startswith",
    "STARTSWITH",
    "text",
    ["text", "text"],
    "boolean",
    strict((args) => asText(at(args, 0)).startsWith(asText(at(args, 1)))),
  ),
  scalar(
    "replace",
    "REPLACE",
    "text",
    ["text", "text", "text"],
    "text",
    strict((args) => {
      const [text, from, to] = [asText(at(args, 0)), asText(at(args, 1)), asText(at(args, 2))];
      // Buscar un texto vacío no cambia nada.
      if (from === "") return text;
      const pieces = text.split(from);
      const cuts = pieces.length - 1;
      boundedText(
        text.length + cuts * (to.length - from.length),
        () => letterCount(text) + cuts * (letterCount(to) - letterCount(from)),
      );
      return pieces.join(to);
    }),
  ),

  // Fecha. De un instante se toma su día en la zona de la configuración.
  scalar(
    "year",
    "YEAR",
    "date",
    ["day"],
    "integer",
    datePart((d) => partsOf(d).year),
  ),
  scalar(
    "quarter",
    "QUARTER",
    "date",
    ["day"],
    "integer",
    datePart((d) => Math.ceil(partsOf(d).month / 3)),
  ),
  scalar(
    "month",
    "MONTH",
    "date",
    ["day"],
    "integer",
    datePart((d) => partsOf(d).month),
  ),
  scalar(
    "day",
    "DAY",
    "date",
    ["day"],
    "integer",
    datePart((d) => partsOf(d).day),
  ),
  scalar(
    "weekday",
    "WEEKDAY",
    "date",
    ["day"],
    "integer",
    // 1 es el primer día de la semana configurada.
    datePart((d, settings) => daysIntoWeek(d, settings.weekStart) + 1),
  ),
  scalar(
    "hour",
    "HOUR",
    "date",
    ["datetime"],
    "integer",
    strict((args, settings) => {
      const clock = clockReading(asText(at(args, 0)), settings.zone);
      return clock && whole(clock.hour);
    }),
  ),
  scalar(
    "date",
    "DATE",
    "date",
    ["number", "number", "number"],
    "date",
    strict((args) => dateOf(asWhole(at(args, 0)), asWhole(at(args, 1)), asWhole(at(args, 2)))),
  ),
  scalar(
    "periodstart",
    "PERIODSTART",
    "date",
    ["day", "period"],
    "date",
    onDays(([day], args, settings) => periodStart(day, periodOf(at(args, 1)), settings.weekStart)),
  ),
  scalar(
    "dateadd",
    "DATEADD",
    "date",
    ["day", "number", "period"],
    "date",
    onDays(([day], args) => addPeriods(day, asCount(at(args, 1)), periodOf(at(args, 2)))),
  ),
  scalar(
    "datediff",
    "DATEDIFF",
    "date",
    ["day", "day", "period"],
    "integer",
    onDays(
      ([from, to], args, settings) =>
        whole(periodsBetween(from, to, periodOf(at(args, 2)), settings.weekStart)),
      2,
    ),
  ),
  scalar("today", "TODAY", "date", [], "date", (_args, settings) => settings.today),

  // Resúmenes. Todos admiten una condición al final.
  summary("SUM", ["number", "boolean"], "sum"),
  summary("AVERAGE", ["number", "boolean"], "average"),
  summary("COUNT", ["any", "boolean"], "integer"),
  summary("COUNTUNIQUE", ["same", "boolean"], "integer"),
  summary("COUNTROWS", ["table", "boolean"], "integer", 0),
  summary("MIN", ["ordered", "boolean"], "same"),
  summary("MAX", ["ordered", "boolean"], "same"),

  // De contexto
  context("TOTAL", ["any"], "same", ["cut"]),
  context("RUNNING", ["number"], "same"),
  context("COMPARED", ["any"], "same"),
  context("CHANGE", ["number"], "float"),
];

/** Si se escribe con un signo y no con su nombre. */
export const isSignFunction = (fn: FormulaFunction): boolean => !/^[A-Z]/.test(fn.text);
/** Si el argumento `i` es un corte: nombra una columna de la respuesta, no pide su valor. */
export const isCut = (fn: FormulaFunction, i: number): boolean =>
  i >= fn.args.length && fn.rest?.[0] === "cut";

/** Las funciones por la forma en que se guardan. Un `Map`: `constructor` no es una función. */
export const FORMULA_FUNCTIONS: ReadonlyMap<string, FormulaFunction> = new Map(
  FUNCTIONS.map((fn) => [fn.id, fn]),
);
/** Las que se escriben con su nombre, por ese nombre. */
export const FORMULA_NAMES: ReadonlyMap<string, FormulaFunction> = new Map(
  FUNCTIONS.filter((fn) => !isSignFunction(fn)).map((fn) => [fn.text, fn]),
);

/** Los operadores de dos lados, por su signo, y qué tan fuerte juntan. */
export const FORMULA_OPERATORS: ReadonlyMap<
  string,
  { readonly fn: string; readonly power: number }
> = new Map([
  ["=", { fn: "equal", power: 1 }],
  ["<>", { fn: "not_equal", power: 1 }],
  ["<", { fn: "less", power: 1 }],
  ["<=", { fn: "less_or_equal", power: 1 }],
  [">", { fn: "greater", power: 1 }],
  [">=", { fn: "greater_or_equal", power: 1 }],
  ["&", { fn: "concat", power: 2 }],
  ["+", { fn: "add", power: 3 }],
  ["-", { fn: "subtract", power: 3 }],
  ["*", { fn: "multiply", power: 4 }],
  ["/", { fn: "divide", power: 4 }],
]);

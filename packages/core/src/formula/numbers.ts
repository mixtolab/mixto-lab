/**
 * Los números de una fórmula (ADR 0228, punto 4). Un entero o un decimal es una fracción exacta de
 * enteros grandes: sumar, restar y multiplicar no pierde nada, y una división entre totales se
 * redondea una sola vez, al entregarla. Un aproximado (`float`) es un número de JavaScript.
 */
import { AppError } from "../errors";
import {
  AVERAGE_EXTRA_DECIMALS,
  finite,
  formatExact,
  pow10,
  quotientExact,
  integerValue as writtenInteger,
} from "../exact";

export { finite, pow10 };

/** `n / d`, con `d` mayor que cero. */
export interface Exact {
  readonly n: bigint;
  readonly d: bigint;
  /** Los decimales de donde salió. Sin una división de por medio, `d` es `10 ** scale`. */
  readonly scale: number;
}
export type FormulaNumber = Exact | number;

/**
 * Cifras que puede tener cada parte de una fracción (ADR 0228, punto 4.6). Ningún dato real se
 * acerca; sin tope, una fórmula que multiplica muchas veces números enormes ocuparía al proceso.
 */
export const FORMULA_MAX_DIGITS = 1_000;
/** Cifras de un aproximado que se toman por buenas al redondearlo. */
const FLOAT_DIGITS = 15;
const absolute = (value: bigint): bigint => (value < 0n ? -value : value);

function bounded(value: Exact): Exact {
  if (value.d > LIMIT || value.n > LIMIT || value.n < -LIMIT) {
    throw new AppError("validation_failed", "A number in the formula is too large to be exact", {
      details: { reason: "number_too_large" },
    });
  }
  return value;
}
const LIMIT = 10n ** BigInt(FORMULA_MAX_DIGITS);

const EXACT_TEXT = /^(-?)(\d+)(?:\.(\d+))?$/;

/** Un entero o decimal como viaja (`packages/connectors`, `values.ts`), o `null` si no lo es. */
export function exactOf(value: unknown): Exact | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) ? { n: BigInt(value), d: 1n, scale: 0 } : null;
  }
  const match = typeof value === "string" ? EXACT_TEXT.exec(value) : null;
  if (!match) return null;
  const fraction = match[3] ?? "";
  return {
    n: BigInt(`${match[1]}${match[2]}${fraction}`),
    d: pow10(fraction.length),
    scale: fraction.length,
  };
}

export const isExact = (value: FormulaNumber): value is Exact => typeof value !== "number";

/** El aproximado más cercano. `null` si no cabe. */
export function toFloat(value: FormulaNumber): number | null {
  if (!isExact(value)) return finite(value);
  return quotientExact({ coefficient: value.n, scale: 0 }, { coefficient: value.d, scale: 0 });
}

export function add(a: Exact, b: Exact): Exact {
  const scale = Math.max(a.scale, b.scale);
  if (a.d === b.d) return bounded({ n: a.n + b.n, d: a.d, scale });
  // Entre decimales sin dividir, basta la escala mayor: así el denominador no crece.
  const [small, large] = a.d < b.d ? [a, b] : [b, a];
  if (large.d % small.d === 0n) {
    return bounded({ n: small.n * (large.d / small.d) + large.n, d: large.d, scale });
  }
  return bounded({ n: a.n * b.d + b.n * a.d, d: a.d * b.d, scale });
}
export const negate = (a: Exact): Exact => ({ n: -a.n, d: a.d, scale: a.scale });
export const multiply = (a: Exact, b: Exact): Exact =>
  bounded({ n: a.n * b.n, d: a.d * b.d, scale: a.scale + b.scale });
/** `a / b`, o `null` si `b` es cero. */
export function divide(a: Exact, b: Exact): Exact | null {
  if (b.n === 0n) return null;
  const sign = b.n < 0n ? -1n : 1n;
  return bounded({ n: a.n * b.d * sign, d: a.d * b.n * sign, scale: Math.max(a.scale, b.scale) });
}
export function compare(a: Exact, b: Exact): number {
  const left = a.d === b.d ? a.n : a.n * b.d;
  const right = a.d === b.d ? b.n : b.n * a.d;
  return left < right ? -1 : left > right ? 1 : 0;
}

export type Rounding = "nearest" | "down" | "up";

/**
 * Con `places` decimales (negativo: a decenas, centenas). `nearest` aleja la mitad del cero; `down`
 * y `up` van al menor y al mayor, también en los negativos.
 */
export function round(value: Exact, places: number, how: Rounding = "nearest"): Exact {
  const up = places >= 0 ? pow10(places) : 1n;
  const down = places >= 0 ? 1n : pow10(-places);
  const n = value.n * up;
  const d = value.d * down;
  let whole: bigint;
  if (how === "nearest") {
    const magnitude = (2n * absolute(n) + d) / (2n * d);
    whole = n < 0n ? -magnitude : magnitude;
  } else {
    whole = n / d;
    // La división de enteros corta hacia el cero.
    if (n % d !== 0n) {
      if (how === "down" && n < 0n) whole -= 1n;
      if (how === "up" && n > 0n) whole += 1n;
    }
  }
  return { n: whole * down, d: up, scale: Math.max(0, places) };
}

/**
 * Un aproximado escrito con sus 15 cifras. Un empate va a la cifra par, que es como lo escribe toda
 * fuente (`%.15g`); JavaScript lo aleja del cero. Solo hay empate si el número es exactamente uno de
 * 16 cifras que termina en 5.
 */
function fifteen(value: number): string {
  const text = value.toExponential(FLOAT_DIGITS - 1);
  const longer = value.toExponential(FLOAT_DIGITS);
  const end = longer.indexOf("e");
  if (longer[end - 1] !== "5" || Number(longer) !== value) return text;
  // Los decimales de verdad del número: si después del 5 hay algo más, no es un empate.
  if (/[1-9]/.test(value.toExponential(100).slice(end, -(longer.length - end)))) return text;
  const at = text.indexOf("e") - 1;
  const last = Number(text[at]);
  return last % 2 === 0 ? text : `${text.slice(0, at)}${last - 1}${text.slice(at + 1)}`;
}

/** Un aproximado tomado por sus 15 cifras: `2.675` es 2,675 y no 2,67499999999999982. */
export function exactOfFloat(value: number): Exact {
  const [mantissa = "0", exponent = "0"] = fifteen(value).split("e");
  const digitsOnly = BigInt(mantissa.replace(".", ""));
  const scale = FLOAT_DIGITS - 1 - Number(exponent);
  return scale >= 0
    ? { n: digitsOnly, d: pow10(scale), scale }
    : { n: digitsOnly * pow10(-scale), d: 1n, scale: 0 };
}

/** Un aproximado con solo sus 15 cifras. */
const shortFloat = (value: number): number => Number(fifteen(value));

/**
 * Menor, igual o mayor. Un aproximado se compara por sus 15 cifras, igual que al redondearlo: así
 * `0.3 / 0.1 = 3` se cumple por fila, que es aproximado, y entre totales, que es exacto.
 */
export function compareNumbers(a: FormulaNumber, b: FormulaNumber): number {
  if (typeof a === "number" && typeof b === "number") {
    if (a === b) return 0;
    const [x, y] = [shortFloat(a), shortFloat(b)];
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return compare(isExact(a) ? a : exactOfFloat(a), isExact(b) ? b : exactOfFloat(b));
}

/** Un entero como viaja: número si cabe exacto; si no, texto. */
export const integerValue = (value: Exact): number | string => writtenInteger(value.n / value.d);

/**
 * Un decimal como viaja, en texto. Lo que no termina se escribe con doce decimales más que el dato
 * del que salió, sin ceros de sobra: igual que un promedio de hoy (ADR 0160).
 */
export function decimalValue(value: Exact): string {
  const exact = pow10(value.scale);
  if (exact % value.d === 0n) {
    return formatExact({ coefficient: value.n * (exact / value.d), scale: value.scale });
  }
  let scale = value.scale + AVERAGE_EXTRA_DECIMALS;
  let { n } = round(value, scale);
  while (scale > value.scale && n % 10n === 0n) {
    n /= 10n;
    scale -= 1;
  }
  return formatExact({ coefficient: n, scale });
}

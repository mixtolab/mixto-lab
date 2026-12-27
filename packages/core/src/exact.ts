/**
 * La aritmética exacta de `integer` y `decimal` (ADR 0160 y 0228): un entero grande y una escala. Pasar
 * un decimal a número de JavaScript pierde dígitos, y una suma de dinero tiene que dar lo mismo que a
 * mano. La usan el motor de forma y las fórmulas: así un promedio, una división o un número escrito no
 * dependen de cuál de los dos lo hizo.
 */

/** El número `coefficient / 10^scale`. */
export interface Exact {
  readonly coefficient: bigint;
  readonly scale: number;
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

export const pow10 = (exponent: number): bigint => 10n ** BigInt(exponent);

const atScale = (value: Exact, scale: number): bigint =>
  scale === value.scale ? value.coefficient : value.coefficient * pow10(scale - value.scale);

export function addExact(a: Exact, b: Exact): Exact {
  const scale = Math.max(a.scale, b.scale);
  return { coefficient: atScale(a, scale) + atScale(b, scale), scale };
}

export function compareExact(a: Exact, b: Exact): number {
  const scale = Math.max(a.scale, b.scale);
  const left = atScale(a, scale);
  const right = atScale(b, scale);
  return left < right ? -1 : left > right ? 1 : 0;
}

export function formatExact({ coefficient, scale }: Exact): string {
  const negative = coefficient < 0n;
  const digits = (negative ? -coefficient : coefficient).toString().padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  const text = scale === 0 ? whole : `${whole}.${digits.slice(digits.length - scale)}`;
  return negative ? `-${text}` : text;
}

/** Un entero como viaja `integer`: número si cabe exacto; si no, texto. */
export function integerValue(value: bigint): number | string {
  return value >= -MAX_SAFE && value <= MAX_SAFE ? Number(value) : value.toString();
}

/** Los decimales que un promedio suma a los de su columna antes de redondear. */
export const AVERAGE_EXTRA_DECIMALS = 12;

/**
 * El promedio exacto: `sum / count`, con los decimales de la columna más
 * `AVERAGE_EXTRA_DECIMALS`, redondeando la mitad lejos del cero (como Postgres), y sin ceros a
 * la derecha más allá de los de la columna.
 */
export function averageExact(sum: Exact, count: number): Exact {
  const divisor = BigInt(count);
  let scale = sum.scale + AVERAGE_EXTRA_DECIMALS;
  const negative = sum.coefficient < 0n;
  const magnitude = (negative ? -sum.coefficient : sum.coefficient) * pow10(AVERAGE_EXTRA_DECIMALS);
  let quotient = magnitude / divisor;
  if ((magnitude % divisor) * 2n >= divisor) quotient += 1n;
  while (scale > sum.scale && quotient % 10n === 0n) {
    quotient /= 10n;
    scale -= 1;
  }
  return { coefficient: negative ? -quotient : quotient, scale };
}

/** Dígitos de más con que se calcula un cociente antes de pasarlo al número más cercano. */
const QUOTIENT_DIGITS = 40;

/** La mayor potencia de diez que un número guarda exacta. */
const SAFE_POWER = 22;
/** Escritas como número desde su texto, que se redondea bien: `10 ** n` no lo asegura. */
const POWERS_OF_TEN = Array.from({ length: SAFE_POWER + 1 }, (_, n) => Number(`1e${n}`));

const digitsOf = (value: bigint): number => (value < 0n ? -value : value).toString().length;

/**
 * `a / b` como número, calculado sobre los enteros y redondeado una sola vez: `0.3 / 0.1` da 3, no
 * 2,9999999999999996. `null` si `b` es cero o si el cociente no cabe en un número.
 */
export function quotientExact(a: Exact, b: Exact): number | null {
  if (b.coefficient === 0n) return null;
  const short = quotientOfSafe(a, b);
  if (short !== undefined) return short;
  const shift = QUOTIENT_DIGITS + Math.max(0, digitsOf(b.coefficient) - digitsOf(a.coefficient));
  const quotient = (a.coefficient * pow10(shift)) / b.coefficient;
  return finite(Number(`${quotient}e${b.scale - a.scale - shift}`));
}

/**
 * El mismo cociente sin enteros grandes, cuando no hace falta: si el numerador y el denominador,
 * ya con la misma escala, son enteros que un número guarda exacto, una sola división de números
 * es el cociente redondeado una sola vez, igual que arriba. `undefined` si no es el caso.
 */
function quotientOfSafe(a: Exact, b: Exact): number | null | undefined {
  const limit = Number.MAX_SAFE_INTEGER;
  let numerator = Number(a.coefficient);
  let denominator = Number(b.coefficient);
  if (Math.abs(numerator) > limit || Math.abs(denominator) > limit) return undefined;
  // a / b = (ca / cb) · 10^(sb - sa): la escala se pasa al lado que la necesita.
  const delta = b.scale - a.scale;
  const power = POWERS_OF_TEN[Math.abs(delta)];
  if (power === undefined) return undefined;
  if (delta > 0) numerator *= power;
  else if (delta < 0) denominator *= power;
  if (Math.abs(numerator) > limit || Math.abs(denominator) > limit) return undefined;
  return finite(numerator / denominator);
}

/** Lo que `float` no puede representar llega como nulo, igual que desde una fuente. */
export function finite(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  // Un cero se escribe de una sola forma: sin signo.
  return value === 0 ? 0 : value;
}

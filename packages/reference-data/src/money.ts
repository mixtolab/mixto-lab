/**
 * El dinero va en la unidad mínima de la moneda, como entero, y se escribe como decimal exacto.
 * Los precios se piensan en "unidades de precio" de dos decimales y se ajustan a los decimales
 * que diga la configuración.
 */
export function formatMoney(minor: number, decimals: number): string {
  const sign = minor < 0 ? "-" : "";
  const digits = String(Math.abs(minor)).padStart(decimals + 1, "0");
  if (decimals === 0) return `${sign}${digits}`;
  return `${sign}${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`;
}

/** `percent` por ciento de un importe, truncado hacia cero. */
export function percentOf(minor: number, percent: number): number {
  return Math.trunc((minor * percent) / 100);
}

/** Reparte `total` en proporción a `weights`, sin que sobre ni falte una unidad mínima. */
export function prorate(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((all, weight) => all + weight, 0);
  let given = 0;
  let accumulated = 0;
  return weights.map((weight) => {
    accumulated += weight;
    const upTo = sum === 0 ? 0 : Math.trunc((total * accumulated) / sum);
    const share = upTo - given;
    given = upTo;
    return share;
  });
}

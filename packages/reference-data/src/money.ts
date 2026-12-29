/**
 * Money goes in the minimum unit of the currency, as an integer, and is written as an exact
 * decimal. Prices are thought in "price units" of two decimals and adjusted to the decimals the
 * configuration says.
 */
export function formatMoney(minor: number, decimals: number): string {
  const sign = minor < 0 ? "-" : "";
  const digits = String(Math.abs(minor)).padStart(decimals + 1, "0");
  if (decimals === 0) return `${sign}${digits}`;
  return `${sign}${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`;
}

/** `percent` percent of an amount, truncated toward zero. */
export function percentOf(minor: number, percent: number): number {
  return Math.trunc((minor * percent) / 100);
}

/** Splits `total` in proportion to `weights`, without a minimum unit left over or missing. */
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

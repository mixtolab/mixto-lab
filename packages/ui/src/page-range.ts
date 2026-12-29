/**
 * The page really shown. A page out of range (the data changed, or the address brings anything) is
 * moved to the nearest one, and without data there is only one.
 */
export function pageRange(page: number, pageCount: number): { page: number; pageCount: number } {
  const count = Number.isFinite(pageCount) ? Math.max(1, Math.trunc(pageCount)) : 1;
  const wanted = Number.isFinite(page) ? Math.trunc(page) : 1;
  return { page: Math.min(Math.max(wanted, 1), count), pageCount: count };
}

/**
 * La página que de verdad se muestra. Una página fuera de rango (los datos cambiaron, o la
 * dirección trae cualquier cosa) se acerca a la más cercana, y sin datos hay una sola.
 */
export function pageRange(page: number, pageCount: number): { page: number; pageCount: number } {
  const count = Number.isFinite(pageCount) ? Math.max(1, Math.trunc(pageCount)) : 1;
  const wanted = Number.isFinite(page) ? Math.trunc(page) : 1;
  return { page: Math.min(Math.max(wanted, 1), count), pageCount: count };
}

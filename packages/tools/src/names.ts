/**
 * Los nombres más parecidos a uno que no existe: la pista que deja que un agente se corrija solo.
 * Compara sin mayúsculas, tildes ni separadores. La lista que se le pasa es la de lo que la persona
 * puede ver: una sugerencia no revela que algo existe.
 */
const MAX_NAME = 100;
/** Cuántos candidatos se comparan. Los demás no se sugieren. */
const MAX_CANDIDATES = 2_000;
const MAX_SUGGESTIONS = 5;
/** Bajo este largo, estar contenido en otro nombre no dice nada. */
const MIN_CONTAINED = 3;

const plain = (name: string): string =>
  name
    .slice(0, MAX_NAME)
    .normalize("NFD")
    .replace(/[\p{M}\s_.-]/gu, "")
    .toLowerCase();

/** Cuántas letras puede haber de diferencia, por largos que sean los nombres. */
const MAX_CHANGES = 8;

/** Lo que costó comparar: casillas llenadas. Con ella se prueba que el trabajo tiene tope. */
export interface NameWork {
  steps: number;
}

/**
 * Cuántos cambios de una letra (quitar, poner, cambiar) hay de un texto al otro, o nulo si son más
 * que `most`. Llena solo la franja donde puede haber una respuesta y se detiene al pasarse.
 */
function distance(a: string, b: string, most: number, work: NameWork): number | null {
  if (Math.abs(a.length - b.length) > most) return null;
  const beyond = most + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => Math.min(j, beyond));
  for (let i = 1; i <= a.length; i += 1) {
    const row = new Array<number>(b.length + 1).fill(beyond);
    if (i <= most) row[0] = i;
    let best = row[0] ?? beyond;
    for (let j = Math.max(1, i - most); j <= Math.min(b.length, i + most); j += 1) {
      work.steps += 1;
      const change = (previous[j - 1] ?? beyond) + (a[i - 1] === b[j - 1] ? 0 : 1);
      const cell = Math.min(change, (previous[j] ?? beyond) + 1, (row[j - 1] ?? beyond) + 1);
      row[j] = cell;
      best = Math.min(best, cell);
    }
    if (best > most) return null;
    previous = row;
  }
  const total = previous[b.length] ?? beyond;
  return total > most ? null : total;
}

export function closestNames(
  wanted: string,
  candidates: readonly string[],
  work: NameWork = { steps: 0 },
): string[] {
  const target = plain(wanted);
  if (target === "") return [];
  const scored: { name: string; score: number }[] = [];
  for (const name of new Set(candidates.slice(0, MAX_CANDIDATES))) {
    const other = plain(name);
    if (other === "") continue;
    const longest = Math.max(target.length, other.length);
    // Uno que contiene al otro también sirve: «ventas» por «ventas_diarias». Lo que los separa es
    // justo lo que le sobra al más largo.
    const contains =
      Math.min(target.length, other.length) >= MIN_CONTAINED &&
      (other.includes(target) || target.includes(other));
    const most = Math.min(MAX_CHANGES, Math.max(1, Math.floor(longest / 3)));
    const score = contains
      ? Math.abs(target.length - other.length)
      : distance(target, other, most, work);
    if (score !== null) scored.push({ name, score });
  }
  return scored
    .sort((a, b) => a.score - b.score || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, MAX_SUGGESTIONS)
    .map((entry) => entry.name);
}

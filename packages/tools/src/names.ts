/**
 * The names most similar to one that does not exist: the hint that lets an agent correct itself. It
 * compares without case, accents or separators. The list passed to it is that of what the person
 * can see: a suggestion does not reveal that something exists.
 */
const MAX_NAME = 100;
/** How many candidates are compared. The rest are not suggested. */
const MAX_CANDIDATES = 2_000;
const MAX_SUGGESTIONS = 5;
/** Below this length, being contained in another name says nothing. */
const MIN_CONTAINED = 3;

const plain = (name: string): string =>
  name
    .slice(0, MAX_NAME)
    .normalize("NFD")
    .replace(/[\p{M}\s_.-]/gu, "")
    .toLowerCase();

/** How many letters of difference there can be, however long the names are. */
const MAX_CHANGES = 8;

/** What comparing cost: cells filled. With it, it is tested that the work has a cap. */
export interface NameWork {
  steps: number;
}

/**
 * How many one-letter changes (remove, put, change) there are from one text to the other, or null
 * if they are more than `most`. It only fills the band where there can be an answer and stops on
 * going past.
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
    // One that contains the other also serves: "ventas" for "ventas_diarias". What separates them
    // is exactly what the longer one has left over.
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

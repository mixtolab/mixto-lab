/**
 * Which tab a key leads to. The arrows wrap around and disabled tabs are skipped. `null` if the key
 * is not of the tabs or there is none that can be chosen.
 */
export function nextTab(key: string, current: number, enabled: readonly boolean[]): number | null {
  const count = enabled.length;
  const walk = (from: number, step: 1 | -1) => {
    for (let n = 0; n < count; n++) {
      const index = (((from + step * n) % count) + count) % count;
      if (enabled[index]) return index;
    }
    return null;
  };
  if (count === 0) return null;
  if (key === "ArrowRight") return walk(current + 1, 1);
  if (key === "ArrowLeft") return walk(current - 1, -1);
  if (key === "Home") return walk(0, 1);
  if (key === "End") return walk(count - 1, -1);
  return null;
}

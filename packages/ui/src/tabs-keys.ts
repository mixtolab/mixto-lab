/**
 * A qué pestaña lleva una tecla. Las flechas dan la vuelta y las pestañas deshabilitadas se
 * saltan. `null` si la tecla no es de las pestañas o no hay ninguna que se pueda elegir.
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

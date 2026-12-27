/**
 * Datasets guardados: el resultado de un dataset copiado al almacén propio, para que las páginas
 * lean la copia en vez de la fuente (F4 tarea 3, ADR 0269). Aquí va lo que comparten la base, la app
 * y la pantalla; cómo se guarda y cómo se lee vive en la app.
 */

/**
 * Qué se hace cuando el dataset está en modo guardado y ninguna copia vale: porque todavía no se
 * refresca, o porque cambió la versión publicada o la conexión.
 *
 * - `source`: se pregunta a la fuente, como un dataset en vivo.
 * - `unavailable`: se responde que falta refrescar. Para cuando la fuente no puede recibir las
 *   consultas de las páginas.
 */
export const SAVED_DATASET_FALLBACKS = ["source", "unavailable"] as const;
export type SavedDatasetFallback = (typeof SAVED_DATASET_FALLBACKS)[number];

/** Largo máximo del nombre de la columna que guarda la posición de cada fila de una copia. */
const POSITION_BASE = "mixto_position";

/**
 * Un nombre para la columna de posición que no sea el de ninguna columna del dataset. Se compara
 * sin mayúsculas para que tampoco se confundan a la vista.
 */
export function savedPositionColumn(names: readonly string[]): string {
  const taken = new Set(names.map((name) => name.toLowerCase()));
  let name = POSITION_BASE;
  for (let turn = 2; taken.has(name); turn += 1) name = `${POSITION_BASE}_${turn}`;
  return name;
}

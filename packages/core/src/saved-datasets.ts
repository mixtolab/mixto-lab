/**
 * Datasets guardados: el resultado de un dataset copiado al almacén propio, para que las páginas
 * lean la copia en vez de la fuente (F4 tarea 3, ADR 0269). Aquí va lo que comparten la base, la app
 * y la pantalla; cómo se guarda y cómo se lee vive en la app.
 */
import { z } from "zod";
import { DATASET_MAX_REFERENCES } from "./datasets";
import { defineDocument } from "./documents";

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

const uuidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

/**
 * De qué copias salió la copia de un dataset que lee de otros (F4 tarea 4, ADR 0275). Con esto se
 * sabe si quedó atrás: alguna de sus fuentes tiene hoy otra copia, o está atrasada ella misma.
 */
const savedCopyInputsSchema = z.strictObject({
  sources: z
    .array(z.strictObject({ datasetId: uuidSchema, copyId: uuidSchema }))
    .max(DATASET_MAX_REFERENCES),
});
export type SavedCopyInputs = z.output<typeof savedCopyInputsSchema>;

export const savedCopyInputsDocument = defineDocument({
  kind: "saved-copy-inputs",
  versions: { 1: savedCopyInputsSchema },
  current: savedCopyInputsSchema,
  upgrades: {},
});

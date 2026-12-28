/**
 * La forma de lo que entra y devuelve la ruta del acceso a datos de un dataset (ADR 0273): hoy,
 * la clase de cada columna. Lo usan el servidor (para validar entrada y salida) y la pantalla
 * (para saber qué recibe), así que no importa nada del servidor.
 */
import {
  ACCESS_COLUMN_NAME_MAX_LENGTH,
  COLUMN_CLASSES,
  DATASET_COLUMN_TYPES,
  DATASET_MAX_COLUMN_CLASSES,
  PROTECTED_COLUMN_CLASSES,
} from "@mixto/core";
import { z } from "zod";

const uuid = z.string().min(1).max(64);

/** La huella de la política guardada: quien la cambia dice cuál vio. */
const revision = z.string().min(1).max(100);

/**
 * Cambiar las clases de las columnas. `columns` trae todas las que quedan con clase: una columna
 * que no viene, o que viene `normal`, queda sin clase. Las políticas de fila no se tocan.
 */
export const columnClassesInput = z.strictObject({
  expectedRevision: revision,
  columns: z
    .array(
      z.strictObject({
        column: z.string().min(1).max(ACCESS_COLUMN_NAME_MAX_LENGTH),
        class: z.enum(COLUMN_CLASSES),
      }),
    )
    .max(DATASET_MAX_COLUMN_CLASSES),
});
export type ColumnClassesInput = z.output<typeof columnClassesInput>;

/** Desde dónde sigue la lista de datasets sin política: lo que trajo `next` en la página anterior. */
export const openDatasetsCursor = z.string().min(1).max(2000);

/**
 * Una página de los demás datasets publicados de la conexión que no tienen ninguna política:
 * entregan todas sus columnas. `total` los cuenta todos; `datasets` trae los de esta página, por
 * nombre; `next` es con qué pedir la que sigue, o `null` si no hay más.
 */
export const openDatasetsDto = z.strictObject({
  total: z.number().int().min(0),
  datasets: z.array(z.strictObject({ id: uuid, name: z.string() })),
  next: openDatasetsCursor.nullable(),
});
export type OpenDatasetsDto = z.output<typeof openDatasetsDto>;

/** La ficha del acceso de un dataset, como la ve quien lo administra. */
export const datasetAccessDto = z.strictObject({
  revision,
  /** Las columnas que hoy tienen clase. Las demás son normales. */
  columns: z.array(z.strictObject({ column: z.string(), class: z.enum(PROTECTED_COLUMN_CLASSES) })),
  /** Cuántas políticas de fila tiene el dataset. Esta ruta no las cambia. */
  rowPolicies: z.number().int().min(0),
  /**
   * La versión publicada y las columnas que guardó, que son las que la política nombra. `columns`
   * va en `null` si no guardó ninguna (se publicó sin medir su resultado) o no se pueden leer.
   * Todo en `null` si el dataset no tiene versión publicada.
   */
  published: z
    .strictObject({
      number: z.number().int().min(1),
      columns: z
        .array(
          z.strictObject({
            name: z.string(),
            type: z.enum(DATASET_COLUMN_TYPES),
            /** La etiqueta que le puso quien editó el dataset, si le puso una. */
            label: z.string().nullable(),
          }),
        )
        .nullable(),
    })
    .nullable(),
  /** `null` en un dataset que lee de otros y no de una conexión (ADR 0275). */
  connection: z
    .strictObject({
      id: uuid,
      name: z.string(),
      /** Algún dataset de la conexión, este incluido, ya tiene una política de fila o una clase. */
      governed: z.boolean(),
      /** La primera página de los datasets de la conexión que siguen sin política. */
      open: openDatasetsDto,
    })
    .nullable(),
  /** Quien mira: si tiene el permiso de ver datos sensibles. */
  viewer: z.strictObject({ seesSensitive: z.boolean() }),
});
export type DatasetAccessDto = z.output<typeof datasetAccessDto>;

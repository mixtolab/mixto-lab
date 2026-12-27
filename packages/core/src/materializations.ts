/**
 * Materializaciones: las filas de una fuente que no ejecuta consultas (un archivo, una planilla,
 * una API) copiadas a una tabla del almacén propio, donde sí se consultan con SQL (ADR 0033).
 *
 * Aquí van los topes y el documento que guarda las columnas de lo que quedó cargado. Es un
 * documento guardado, con su versión de esquema (ADR 0005). Los esquemas son llanos: lo que un
 * esquema llano no puede decir (nombres que no se repiten, el largo en bytes) lo revisa el
 * almacén al cargar.
 */
import { z } from "zod";
import { DATASET_COLUMN_TYPES } from "./datasets";
import { defineDocument } from "./documents";

/**
 * Largo máximo, en bytes UTF-8, del nombre de una tabla o de una columna del almacén. Es el de
 * la base: un nombre más largo lo recortaría ella sin avisar, y dos nombres distintos podrían
 * terminar siendo el mismo.
 */
export const MATERIALIZATION_NAME_MAX_BYTES = 63;

/** Columnas de una tabla materializada, como máximo. */
export const MATERIALIZATION_MAX_COLUMNS = 1000;

/** Largo máximo de la huella del origen (por ejemplo, el resumen del archivo cargado). */
export const MATERIALIZATION_FINGERPRINT_MAX_LENGTH = 200;

/** Largo máximo del nombre del tipo en el almacén, que se guarda solo para mostrar. */
const SOURCE_TYPE_MAX_LENGTH = 100;

export const materializationColumnSchema = z.strictObject({
  /** El nombre con que se escribe en la consulta. */
  name: z.string().min(1).max(MATERIALIZATION_NAME_MAX_BYTES),
  /** Uno de los diez tipos comunes. */
  type: z.enum(DATASET_COLUMN_TYPES),
  /** El tipo con que quedó en el almacén, solo para mostrar: `bigint`, `timestamp with time zone`. */
  sourceType: z.string().min(1).max(SOURCE_TYPE_MAX_LENGTH),
});
export type MaterializationColumn = z.output<typeof materializationColumnSchema>;

export const materializationColumnsV1Schema = z.strictObject({
  columns: z.array(materializationColumnSchema).min(1).max(MATERIALIZATION_MAX_COLUMNS),
});
export type MaterializationColumns = z.output<typeof materializationColumnsV1Schema>;

/** Las columnas de lo que quedó cargado en una materialización. */
export const materializationColumnsDocument = defineDocument({
  kind: "materialization-columns",
  versions: { 1: materializationColumnsV1Schema },
  current: materializationColumnsV1Schema,
  upgrades: {},
});

/** Un valor de un campo de las opciones de un recurso. */
const resourceOptionValueSchema = z.union([z.string().max(1000), z.number(), z.boolean()]);

export const resourceLoadV1Schema = z.strictObject({
  /** La versión de lo guardado del conector con la que se escribieron las opciones. */
  settingsVersion: z.number().int().min(1),
  /** Las opciones del recurso (ruta, paginación…), como las validó el conector. */
  options: z.record(z.string().min(1).max(40), resourceOptionValueSchema),
  /** El tipo que la persona confirmó para cada columna, por nombre. */
  typeOverrides: z.record(
    z.string().min(1).max(MATERIALIZATION_NAME_MAX_BYTES),
    z.enum(DATASET_COLUMN_TYPES),
  ),
});
export type ResourceLoad = z.output<typeof resourceLoadV1Schema>;

/**
 * Cómo se leyó de su fuente la tabla que quedó cargada, para volver a leerla igual al refrescar
 * (ADR 0091): lo que se pidió al conector y los tipos confirmados. Una tabla de archivos no lo
 * tiene: su origen es el archivo subido (`file-load`).
 */
export const resourceLoadDocument = defineDocument({
  kind: "resource-load",
  versions: { 1: resourceLoadV1Schema },
  current: resourceLoadV1Schema,
  upgrades: {},
});

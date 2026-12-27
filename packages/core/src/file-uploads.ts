/**
 * Archivos que sube una persona para consultarlos con SQL (ADR 0040): los topes y el documento
 * que guarda cómo se leyó el archivo la última vez que se cargó.
 *
 * El archivo se sube por trozos y se guarda en el almacén de archivos de la instalación; de ahí
 * se lee las veces que haga falta (la vista previa, la carga, una carga nueva con otras opciones)
 * sin que la persona lo suba de nuevo. Es un documento guardado, con su versión de esquema
 * (ADR 0005). Los esquemas son llanos: lo que un esquema llano no puede decir (que las opciones
 * calcen con los campos del conector) lo revisa el conector al leer.
 */
import { z } from "zod";
import { DATASET_COLUMN_TYPES } from "./datasets";
import { defineDocument } from "./documents";
import { MATERIALIZATION_NAME_MAX_BYTES } from "./materializations";

/** Largo máximo del nombre con que se subió un archivo. */
export const FILE_UPLOAD_NAME_MAX_LENGTH = 255;

/** Cuánto pesa cada trozo con que se sube un archivo, como máximo y por defecto. */
export const FILE_UPLOAD_PART_MAX_BYTES = 8 * 1024 * 1024;

/** Trozos que puede tener un archivo, como máximo. */
export const FILE_UPLOAD_MAX_PARTS = 10_000;

/** Un valor de un campo de las opciones de un recurso. */
const optionValueSchema = z.union([z.string().max(1000), z.number(), z.boolean()]);

export const fileLoadV1Schema = z.strictObject({
  /** La tabla que quedó cargada con este archivo. */
  table: z.string().min(1).max(MATERIALIZATION_NAME_MAX_BYTES),
  /** La versión de lo guardado del conector con la que se escribieron las opciones. */
  settingsVersion: z.number().int().min(1),
  /** Las opciones del recurso (separador, encabezado…), como las validó el conector. */
  options: z.record(z.string().min(1).max(40), optionValueSchema),
  /** El tipo que la persona confirmó para cada columna, por nombre. */
  typeOverrides: z.record(
    z.string().min(1).max(MATERIALIZATION_NAME_MAX_BYTES),
    z.enum(DATASET_COLUMN_TYPES),
  ),
});
export type FileLoad = z.output<typeof fileLoadV1Schema>;

/** Cómo se leyó un archivo la última vez que se cargó. */
export const fileLoadDocument = defineDocument({
  kind: "file-load",
  versions: { 1: fileLoadV1Schema },
  current: fileLoadV1Schema,
  upgrades: {},
});

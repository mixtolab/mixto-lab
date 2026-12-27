/**
 * La foto del catálogo de una conexión: lo que la fuente dijo que tiene (tablas, vistas, hojas…)
 * con sus columnas, en el momento en que se leyó. Es un documento guardado, con su versión de
 * esquema (ADR 0005). Lo leen igual el explorador, el editor de datasets y el agente.
 *
 * Los esquemas son llanos, sin validaciones con funciones: la copia congelada de cada versión
 * los describe completos.
 */
import { z } from "zod";
import { DATASET_COLUMN_TYPES } from "./datasets";
import { defineDocument } from "./documents";

/** Cuántos recursos se guardan como máximo en una foto. Más allá, la foto queda marcada. */
export const CATALOG_MAX_RESOURCES = 20_000;
/** Cuántos niveles tiene la ruta de un recurso, como máximo. */
export const CATALOG_MAX_PATH_DEPTH = 8;
/** Largo máximo de un nombre de la fuente. Lo que pase se corta al guardar. */
export const CATALOG_NAME_MAX_LENGTH = 300;
export const CATALOG_DESCRIPTION_MAX_LENGTH = 1000;
/** Cuántas columnas se guardan por recurso. Las que sobren se cuentan, pero no se guardan. */
export const CATALOG_MAX_COLUMNS = 2000;

export const CATALOG_RESOURCE_KINDS = ["table", "view", "other"] as const;
export type CatalogResourceKind = (typeof CATALOG_RESOURCE_KINDS)[number];

const nameSchema = z.string().max(CATALOG_NAME_MAX_LENGTH);

export const catalogColumnSchema = z.strictObject({
  name: nameSchema,
  type: z.enum(DATASET_COLUMN_TYPES),
  /** El tipo como lo llama la fuente, para mostrar. Vacío si no lo dijo. */
  sourceType: z.string().max(CATALOG_NAME_MAX_LENGTH).nullable(),
  /** Si la fuente dice que admite nulos. `null` si no lo dijo. */
  nullable: z.boolean().nullable(),
});
export type CatalogColumn = z.output<typeof catalogColumnSchema>;

export const catalogResourceSchema = z.strictObject({
  /** Dónde está, de lo general a lo particular: `["ventas", "pedidos"]`. */
  path: z.array(nameSchema).min(1).max(CATALOG_MAX_PATH_DEPTH),
  kind: z.enum(CATALOG_RESOURCE_KINDS),
  description: z.string().max(CATALOG_DESCRIPTION_MAX_LENGTH).nullable(),
  /** Filas, más o menos, si la fuente lo dice sin contarlas. */
  rowCount: z.number().int().min(0).nullable(),
  /** Cuántas columnas tiene de verdad, aunque se hayan guardado menos. */
  columnCount: z.number().int().min(0),
  columns: z.array(catalogColumnSchema).max(CATALOG_MAX_COLUMNS),
});
export type CatalogResourceEntry = z.output<typeof catalogResourceSchema>;

export const catalogSnapshotV1Schema = z.strictObject({
  resources: z.array(catalogResourceSchema).max(CATALOG_MAX_RESOURCES),
  /** La fuente tiene más recursos que los guardados. */
  truncated: z.boolean(),
});
export type CatalogSnapshot = z.output<typeof catalogSnapshotV1Schema>;

export const catalogSnapshotDocument = defineDocument({
  kind: "catalog-snapshot",
  versions: { 1: catalogSnapshotV1Schema },
  current: catalogSnapshotV1Schema,
  upgrades: {},
});

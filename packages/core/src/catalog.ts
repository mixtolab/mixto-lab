/**
 * The snapshot of a connection's catalog: what the source said it has (tables, views, sheets…) with
 * their columns, at the moment it was read. It is a saved document, with its schema version (ADR
 * 0005). The explorer, the dataset editor and the agent all read it the same way.
 *
 * The schemas are plain, with no validations with functions: the frozen copy of each version
 * describes them in full.
 */
import { z } from "zod";
import { DATASET_COLUMN_TYPES } from "./datasets";
import { defineDocument } from "./documents";

/** How many resources a snapshot keeps at most. Beyond that, the snapshot is marked. */
export const CATALOG_MAX_RESOURCES = 20_000;
/** How many levels a resource's path has, at most. */
export const CATALOG_MAX_PATH_DEPTH = 8;
/** Maximum length of a name from the source. Whatever goes over is cut when saving. */
export const CATALOG_NAME_MAX_LENGTH = 300;
export const CATALOG_DESCRIPTION_MAX_LENGTH = 1000;
/** How many columns are kept per resource. The ones left over are counted, but not kept. */
export const CATALOG_MAX_COLUMNS = 2000;

export const CATALOG_RESOURCE_KINDS = ["table", "view", "other"] as const;
export type CatalogResourceKind = (typeof CATALOG_RESOURCE_KINDS)[number];

const nameSchema = z.string().max(CATALOG_NAME_MAX_LENGTH);

export const catalogColumnSchema = z.strictObject({
  name: nameSchema,
  type: z.enum(DATASET_COLUMN_TYPES),
  /** The type as the source calls it, to display. Empty if it did not say. */
  sourceType: z.string().max(CATALOG_NAME_MAX_LENGTH).nullable(),
  /** Whether the source says it admits nulls. `null` if it did not say. */
  nullable: z.boolean().nullable(),
});
export type CatalogColumn = z.output<typeof catalogColumnSchema>;

export const catalogResourceSchema = z.strictObject({
  /** Where it is, from general to particular: `["ventas", "pedidos"]`. */
  path: z.array(nameSchema).min(1).max(CATALOG_MAX_PATH_DEPTH),
  kind: z.enum(CATALOG_RESOURCE_KINDS),
  description: z.string().max(CATALOG_DESCRIPTION_MAX_LENGTH).nullable(),
  /** Rows, more or less, if the source says so without counting them. */
  rowCount: z.number().int().min(0).nullable(),
  /** How many columns it really has, even if fewer were kept. */
  columnCount: z.number().int().min(0),
  columns: z.array(catalogColumnSchema).max(CATALOG_MAX_COLUMNS),
});
export type CatalogResourceEntry = z.output<typeof catalogResourceSchema>;

export const catalogSnapshotV1Schema = z.strictObject({
  resources: z.array(catalogResourceSchema).max(CATALOG_MAX_RESOURCES),
  /** The source has more resources than the ones kept. */
  truncated: z.boolean(),
});
export type CatalogSnapshot = z.output<typeof catalogSnapshotV1Schema>;

export const catalogSnapshotDocument = defineDocument({
  kind: "catalog-snapshot",
  versions: { 1: catalogSnapshotV1Schema },
  current: catalogSnapshotV1Schema,
  upgrades: {},
});

/**
 * Materializations: the rows of a source that does not run queries (a file, a spreadsheet, an API)
 * copied to a table of our own store, where they can be queried with SQL (ADR 0033).
 *
 * Here go the caps and the document that stores the columns of what was left loaded. It is a saved
 * document, with its schema version (ADR 0005). The schemas are plain: what a plain schema cannot
 * say (names that do not repeat, the length in bytes) is checked by the store when loading.
 */
import { z } from "zod";
import { DATASET_COLUMN_TYPES } from "./datasets";
import { defineDocument } from "./documents";

/**
 * Maximum length, in UTF-8 bytes, of the name of a table or column of the store. It is that of the
 * database: it would trim a longer name without warning, and two different names could end up being
 * the same.
 */
export const MATERIALIZATION_NAME_MAX_BYTES = 63;

/** Columns of a materialized table, at most. */
export const MATERIALIZATION_MAX_COLUMNS = 1000;

/** Maximum length of the origin's fingerprint (for example, the digest of the loaded file). */
export const MATERIALIZATION_FINGERPRINT_MAX_LENGTH = 200;

/** Maximum length of the type name in the store. */
const SOURCE_TYPE_MAX_LENGTH = 100;

export const materializationColumnSchema = z.strictObject({
  /** The name it is written with in the query. */
  name: z.string().min(1).max(MATERIALIZATION_NAME_MAX_BYTES),
  /** One of the ten common types. */
  type: z.enum(DATASET_COLUMN_TYPES),
  /**
   * The type it was left with in the store: `bigint`, `timestamp with time zone`. It is displayed,
   * and it says whether dates and times are instants.
   */
  sourceType: z.string().min(1).max(SOURCE_TYPE_MAX_LENGTH),
});
export type MaterializationColumn = z.output<typeof materializationColumnSchema>;

export const materializationColumnsV1Schema = z.strictObject({
  columns: z.array(materializationColumnSchema).min(1).max(MATERIALIZATION_MAX_COLUMNS),
});
export type MaterializationColumns = z.output<typeof materializationColumnsV1Schema>;

/** The columns of what was left loaded in a materialization. */
export const materializationColumnsDocument = defineDocument({
  kind: "materialization-columns",
  versions: { 1: materializationColumnsV1Schema },
  current: materializationColumnsV1Schema,
  upgrades: {},
});

/** A value of a field of a resource's options. */
const resourceOptionValueSchema = z.union([z.string().max(1000), z.number(), z.boolean()]);

export const resourceLoadV1Schema = z.strictObject({
  /** The version of the connector's saved data with which the options were written. */
  settingsVersion: z.number().int().min(1),
  /** The resource options (path, pagination…), as the connector validated them. */
  options: z.record(z.string().min(1).max(40), resourceOptionValueSchema),
  /** The type the person confirmed for each column, by name. */
  typeOverrides: z.record(
    z.string().min(1).max(MATERIALIZATION_NAME_MAX_BYTES),
    z.enum(DATASET_COLUMN_TYPES),
  ),
});
export type ResourceLoad = z.output<typeof resourceLoadV1Schema>;

/**
 * How the table that was left loaded was read from its source, to read it again the same way when
 * refreshing (ADR 0091): what was asked of the connector and the confirmed types. A table from
 * files does not have it: its origin is the uploaded file (`file-load`).
 */
export const resourceLoadDocument = defineDocument({
  kind: "resource-load",
  versions: { 1: resourceLoadV1Schema },
  current: resourceLoadV1Schema,
  upgrades: {},
});

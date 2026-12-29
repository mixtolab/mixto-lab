/**
 * Files that a person uploads to query them with SQL (ADR 0040): the caps and the document that
 * stores how the file was read the last time it was loaded.
 *
 * The file is uploaded in parts and saved in the installation's file store; from there it is read
 * as many times as needed (the preview, the load, a new load with other options) without the person
 * uploading it again. It is a saved document, with its schema version (ADR 0005). The schemas are
 * plain: what a plain schema cannot say (that the options fit the connector's fields) is checked by
 * the connector when reading.
 */
import { z } from "zod";
import { DATASET_COLUMN_TYPES } from "./datasets";
import { defineDocument } from "./documents";
import { MATERIALIZATION_NAME_MAX_BYTES } from "./materializations";

/** Maximum length of the name a file was uploaded with. */
export const FILE_UPLOAD_NAME_MAX_LENGTH = 255;

/** How much each part a file is uploaded in weighs, at most and by default. */
export const FILE_UPLOAD_PART_MAX_BYTES = 8 * 1024 * 1024;

/** Parts a file can have, at most. */
export const FILE_UPLOAD_MAX_PARTS = 10_000;

/** A value of a field of a resource's options. */
const optionValueSchema = z.union([z.string().max(1000), z.number(), z.boolean()]);

export const fileLoadV1Schema = z.strictObject({
  /** The table that was left loaded with this file. */
  table: z.string().min(1).max(MATERIALIZATION_NAME_MAX_BYTES),
  /** The version of the connector's saved data with which the options were written. */
  settingsVersion: z.number().int().min(1),
  /** The resource options (separator, header…), as the connector validated them. */
  options: z.record(z.string().min(1).max(40), optionValueSchema),
  /** The type the person confirmed for each column, by name. */
  typeOverrides: z.record(
    z.string().min(1).max(MATERIALIZATION_NAME_MAX_BYTES),
    z.enum(DATASET_COLUMN_TYPES),
  ),
});
export type FileLoad = z.output<typeof fileLoadV1Schema>;

/** How a file was read the last time it was loaded. */
export const fileLoadDocument = defineDocument({
  kind: "file-load",
  versions: { 1: fileLoadV1Schema },
  current: fileLoadV1Schema,
  upgrades: {},
});

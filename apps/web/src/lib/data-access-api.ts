/**
 * The shape of what goes into and comes out of the data access route of a dataset (ADR 0273):
 * today, the class of each column. The server uses it (to validate input and output) and the screen
 * (to know what it receives), so it imports nothing from the server.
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

/** The fingerprint of the saved policy: whoever changes it says which one they saw. */
const revision = z.string().min(1).max(100);

/**
 * Change the classes of the columns. `columns` brings all those that are left with a class: a
 * column that does not come, or comes as `normal`, is left without a class. Row policies are not
 * touched.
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
  /**
   * The columns named by their place that whoever saves confirms are still the ones they protected
   * (ADR 0349), and the number of the published version they looked at to know it.
   */
  confirm: z
    .array(z.string().min(1).max(ACCESS_COLUMN_NAME_MAX_LENGTH))
    .max(DATASET_MAX_COLUMN_CLASSES)
    .optional(),
  version: z.number().int().min(1).optional(),
});
export type ColumnClassesInput = z.output<typeof columnClassesInput>;

/**
 * From where the list of datasets without a policy continues: what the previous page brought in
 * `next`.
 */
export const openDatasetsCursor = z.string().min(1).max(2000);

/**
 * A page of the other published datasets of the connection that have no policy: they deliver all
 * their columns. `total` counts them all; `datasets` brings those of this page, by name; `next` is
 * what to ask the following one with, or `null` if there are no more.
 */
export const openDatasetsDto = z.strictObject({
  total: z.number().int().min(0),
  datasets: z.array(z.strictObject({ id: uuid, name: z.string() })),
  next: openDatasetsCursor.nullable(),
});
export type OpenDatasetsDto = z.output<typeof openDatasetsDto>;

/** The access sheet of a dataset, as whoever administers it sees it. */
export const datasetAccessDto = z.strictObject({
  revision,
  /** The columns that today have a class. The others are normal. */
  columns: z.array(z.strictObject({ column: z.string(), class: z.enum(PROTECTED_COLUMN_CLASSES) })),
  /** How many row policies the dataset has. This route does not change them. */
  rowPolicies: z.number().int().min(0),
  /**
   * The columns named by their place that nobody has confirmed for what is published (ADR 0349):
   * while there is one, the dataset delivers nothing. Absent if there are none.
   */
  unconfirmed: z.array(z.string()).optional(),
  /**
   * The published version and the columns it saved, which are the ones the policy names. `columns`
   * is `null` if it saved none (it was published without measuring its result) or they cannot be
   * read. All `null` if the dataset has no published version.
   */
  published: z
    .strictObject({
      number: z.number().int().min(1),
      columns: z
        .array(
          z.strictObject({
            name: z.string(),
            type: z.enum(DATASET_COLUMN_TYPES),
            /** The label whoever edited the dataset gave it, if they gave one. */
            label: z.string().nullable(),
          }),
        )
        .nullable(),
    })
    .nullable(),
  /** `null` in a dataset that reads from others and not from a connection (ADR 0275). */
  connection: z
    .strictObject({
      id: uuid,
      name: z.string(),
      /** Some dataset of the connection, this one included, already has a row policy or a class. */
      governed: z.boolean(),
      /** The first page of the datasets of the connection that are still without a policy. */
      open: openDatasetsDto,
    })
    .nullable(),
  /** Whoever looks: whether they have the permission to see sensitive data. */
  viewer: z.strictObject({ seesSensitive: z.boolean() }),
});
export type DatasetAccessDto = z.output<typeof datasetAccessDto>;

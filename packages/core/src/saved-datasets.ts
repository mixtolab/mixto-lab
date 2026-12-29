/**
 * Saved datasets: the result of a dataset copied to our own store, so that pages read the copy
 * instead of the source (F4 task 3, ADR 0269). Here goes what the database, the app and the screen
 * share; how it is saved and how it is read lives in the app.
 */
import { z } from "zod";
import { DATASET_MAX_REFERENCES } from "./datasets";
import { defineDocument } from "./documents";

/**
 * What is done when the dataset is in saved mode and no copy is valid: because it has not been
 * refreshed yet, or because the published version or the connection changed.
 *
 * - `source`: the source is asked, like a live dataset.
 * - `unavailable`: the answer is that it needs refreshing. For when the source cannot receive the
 *   pages' queries.
 */
export const SAVED_DATASET_FALLBACKS = ["source", "unavailable"] as const;
export type SavedDatasetFallback = (typeof SAVED_DATASET_FALLBACKS)[number];

/** Maximum length of the name of the column that stores the position of each row of a copy. */
const POSITION_BASE = "mixto_position";

/**
 * A name for the position column that is not that of any column of the dataset. It is compared
 * without capitals so that they are not confused by eye either.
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
 * Which copies the copy of a dataset that reads from others came out of (F4 task 4, ADR 0275). With
 * this it is known whether it fell behind: some of its sources has another copy today, or is behind
 * itself.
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

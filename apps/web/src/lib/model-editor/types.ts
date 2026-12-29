import type { DatasetColumn, DatasetParameter } from "@mixto/core";

/** A dataset that can be put as a table of a model, with the columns it publishes. */
export interface ModelDataset {
  id: string;
  name: string;
  columns: DatasetColumn[];
  parameters: DatasetParameter[];
}

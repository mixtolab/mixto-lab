import type { DatasetColumn, DatasetParameter } from "@mixto/core";

/** Un dataset que se puede poner como tabla de un modelo, con las columnas que publica. */
export interface ModelDataset {
  id: string;
  name: string;
  columns: DatasetColumn[];
  parameters: DatasetParameter[];
}

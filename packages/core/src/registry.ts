/**
 * All the saved documents the app knows. When adding a new document type it is added here, and the
 * contract test requires frozen schemas and examples of it.
 */

import { catalogSnapshotDocument } from "./catalog";
import { comparisonRuleDocument } from "./comparison-rule";
import { dataModelDocument } from "./data-model";
import { datasetSchemaChangeDocument } from "./dataset-schema";
import { datasetDefinitionDocument } from "./datasets";
import type { DocumentDefinition } from "./documents";
import { fileLoadDocument } from "./file-uploads";
import { materializationColumnsDocument, resourceLoadDocument } from "./materializations";
import { pageDocument } from "./page-document";
import { pageStateDocument } from "./page-state";
import { savedCopyInputsDocument } from "./saved-datasets";
import { themeDocument } from "./theme";

export const DOCUMENTS: readonly DocumentDefinition<unknown>[] = [
  themeDocument,
  datasetDefinitionDocument,
  materializationColumnsDocument,
  fileLoadDocument,
  datasetSchemaChangeDocument,
  catalogSnapshotDocument,
  resourceLoadDocument,
  pageDocument,
  comparisonRuleDocument,
  pageStateDocument,
  dataModelDocument,
  savedCopyInputsDocument,
];

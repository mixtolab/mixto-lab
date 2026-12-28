/**
 * Todos los documentos guardados que conoce la app. Al agregar un tipo de documento nuevo se
 * suma aquí, y la prueba de contrato le exige esquemas congelados y ejemplos.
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

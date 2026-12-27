/** Qué modelos de datos declara una versión de página (ADR 0246). */
import { pageVersion } from "@mixto/db";
import { type SQL, sql } from "drizzle-orm";

/**
 * Condición sobre `page_version`: su documento declara este modelo en `models`. Lee el documento
 * guardado, como llegó: por eso compara los ids en minúsculas.
 */
export const versionDeclaresModel = (modelId: string): SQL =>
  sql`exists (select 1 from jsonb_each(coalesce(${pageVersion.document} -> 'models', '{}'::jsonb))
      as declared where lower(declared.value ->> 'id') = ${modelId.toLowerCase()})`;

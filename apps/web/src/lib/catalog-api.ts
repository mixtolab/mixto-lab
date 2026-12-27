/**
 * La forma de lo que entra y sale de las rutas del catálogo de una conexión. Una ruta nunca
 * devuelve más de lo que dice su esquema de salida. La interfaz y el agente leen lo mismo.
 */
import { CATALOG_NAME_MAX_LENGTH, CATALOG_RESOURCE_KINDS, DATASET_COLUMN_TYPES } from "@mixto/core";
import { z } from "zod";

/** Lo que se sabe de la foto del catálogo sin abrirla. */
export const catalogSummaryDto = z.object({
  connectionId: z.string(),
  connectorId: z.string(),
  readAt: z.date(),
  resourceCount: z.number(),
  truncated: z.boolean(),
});

const kindSchema = z.enum(CATALOG_RESOURCE_KINDS);

export const catalogListItemDto = z.object({
  path: z.array(z.string()),
  kind: kindSchema,
  description: z.string().nullable(),
  rowCount: z.number().nullable(),
  columnCount: z.number(),
  matchedColumns: z.array(z.string()),
});

export const catalogPageDto = catalogSummaryDto.extend({
  matched: z.number(),
  total: z.number(),
  offset: z.number(),
  limit: z.number(),
  groups: z.array(z.object({ name: z.string(), count: z.number() })),
  resources: z.array(catalogListItemDto),
});

export const catalogColumnDto = z.object({
  name: z.string(),
  /** Uno de los diez tipos comunes: la pantalla lo nombra con las claves de idioma. */
  type: z.enum(DATASET_COLUMN_TYPES),
  sourceType: z.string().nullable(),
  nullable: z.boolean().nullable(),
});

export const catalogResourceDto = z.object({
  path: z.array(z.string()),
  kind: kindSchema,
  description: z.string().nullable(),
  rowCount: z.number().nullable(),
  columnCount: z.number(),
  columns: z.array(catalogColumnDto),
});

/** `catalog` es `null` mientras la foto no se haya leído de la fuente. */
export const catalogResponse = z.object({ catalog: catalogPageDto.nullable() });
export const catalogSummaryResponse = z.object({ catalog: catalogSummaryDto });
export const catalogResourceResponse = z.object({
  catalog: catalogSummaryDto,
  resource: catalogResourceDto,
});

const intText = z
  .string()
  .regex(/^\d{1,9}$/)
  .transform(Number);

/** Lo que acepta la dirección de `GET catalog`: búsqueda, grupo y página. */
export const catalogQuery = z.strictObject({
  q: z.string().max(200).optional(),
  group: z.string().max(CATALOG_NAME_MAX_LENGTH).optional(),
  offset: intText.optional(),
  limit: intText.optional(),
});

/** Lo que acepta la dirección de `GET catalog/resource`: la ruta como una lista en JSON. */
export const catalogResourceQuery = z.strictObject({
  path: z
    .string()
    .max(4000)
    .transform((text, ctx): string[] => {
      try {
        const parsed: unknown = JSON.parse(text);
        const list = z
          .array(z.string().max(CATALOG_NAME_MAX_LENGTH))
          .min(1)
          .max(8)
          .safeParse(parsed);
        if (list.success) return list.data;
      } catch {
        // Cae al problema de abajo.
      }
      ctx.addIssue({ code: "custom", message: "path must be a JSON list of names" });
      return z.NEVER;
    }),
});

/**
 * Los nombres que ofrece el editor de datasets (tarea 31): tablas que calzan con lo que se escribe
 * y las columnas de las tablas que la consulta ya nombra. Sin descripción, filas ni tipos de la
 * fuente: solo lo que hace falta para completar.
 */
export const catalogHintsDto = z.object({
  readAt: z.date(),
  truncated: z.boolean(),
  tables: z.array(z.object({ path: z.array(z.string()), kind: kindSchema })),
  resources: z.array(
    z.object({
      path: z.array(z.string()),
      columns: z.array(z.object({ name: z.string(), type: z.enum(DATASET_COLUMN_TYPES) })),
    }),
  ),
});
/** `hints` es `null` mientras la foto no se haya leído de la fuente. */
export const catalogHintsResponse = z.object({ hints: catalogHintsDto.nullable() });

/** Lo que acepta la dirección de `GET catalog/hints`: la búsqueda y las rutas cuyas columnas se piden. */
export const catalogHintsQuery = z.strictObject({
  q: z.string().max(200).optional(),
  tables: z
    .string()
    .max(8000)
    .transform((text, ctx): string[][] => {
      try {
        const parsed: unknown = JSON.parse(text);
        const list = z
          .array(z.array(z.string().max(CATALOG_NAME_MAX_LENGTH)).min(1).max(8))
          .max(8)
          .safeParse(parsed);
        if (list.success) return list.data;
      } catch {
        // Cae al problema de abajo.
      }
      ctx.addIssue({ code: "custom", message: "tables must be a JSON list of paths" });
      return z.NEVER;
    })
    .optional(),
});

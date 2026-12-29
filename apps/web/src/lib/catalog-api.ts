/**
 * The shape of what goes into and comes out of the catalog routes of a connection. A route never
 * returns more than its output schema says. The interface and the agent read the same.
 */
import { CATALOG_NAME_MAX_LENGTH, CATALOG_RESOURCE_KINDS, DATASET_COLUMN_TYPES } from "@mixto/core";
import { z } from "zod";

/** What is known of the catalog snapshot without opening it. */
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
  /** One of the ten common types: the screen names it with the language keys. */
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

/** `catalog` is `null` while the snapshot has not been read from the source. */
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

/** What the address of `GET catalog` accepts: search, group and page. */
export const catalogQuery = z.strictObject({
  q: z.string().max(200).optional(),
  group: z.string().max(CATALOG_NAME_MAX_LENGTH).optional(),
  offset: intText.optional(),
  limit: intText.optional(),
});

/** What the address of `GET catalog/resource` accepts: the path as a list in JSON. */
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
        // Falls to the problem below.
      }
      ctx.addIssue({ code: "custom", message: "path must be a JSON list of names" });
      return z.NEVER;
    }),
});

/**
 * The names the dataset editor offers (task 31): tables that match what is typed and the columns of
 * the tables the query already names. Without description, rows or source types: only what is
 * needed to complete.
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
/** `hints` is `null` while the snapshot has not been read from the source. */
export const catalogHintsResponse = z.object({ hints: catalogHintsDto.nullable() });

/**
 * What the address of `GET catalog/hints` accepts: the search and the paths whose columns are asked for.
 */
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
        // Falls to the problem below.
      }
      ctx.addIssue({ code: "custom", message: "tables must be a JSON list of paths" });
      return z.NEVER;
    })
    .optional(),
});

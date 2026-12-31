/**
 * The sample a workspace already has (ADR 0370). It carries no mark: it is recognized by what does not
 * change when it is renamed, which is the name its file was uploaded with and the address of its page.
 */
import {
  connection,
  type DatabaseExecutor,
  dataset,
  fileUpload,
  page,
  pageVersion,
} from "@mixto/db";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { LOCALES } from "@/i18n/locales";
import { SAMPLE_CONTENT, sampleFileName } from "./content";

export interface FoundSample {
  /** The address of its page, or `null` if it was deleted and only its data is left. */
  readonly pageSlug: string | null;
}

const CONTENTS = LOCALES.map((locale) => SAMPLE_CONTENT[locale]);

/** The address of a sample page, or that of a second one: `goals-this-quarter-2`. */
const isSampleSlug = (slug: string): boolean =>
  CONTENTS.some(({ pageSlug }) => pageSlug === slug.replace(/-\d+$/, ""));

/** The sample of the workspace, or `null` if nothing of it is left. */
export async function findSample(
  db: DatabaseExecutor,
  workspaceId: string,
): Promise<FoundSample | null> {
  const rows = await db
    .selectDistinct({ pageSlug: page.slug, createdAt: page.createdAt })
    .from(fileUpload)
    .innerJoin(
      connection,
      and(eq(connection.id, fileUpload.connectionId), isNull(connection.deletingAt)),
    )
    .leftJoin(dataset, eq(dataset.connectionId, connection.id))
    // The page of somebody's own with the same address reads other data.
    .leftJoin(pageVersion, sql`${pageVersion.datasetIds} @> array[${dataset.id}]`)
    .leftJoin(page, and(eq(page.id, pageVersion.pageId), isNull(page.deletedAt)))
    .where(
      and(
        eq(fileUpload.workspaceId, workspaceId),
        inArray(fileUpload.fileName, CONTENTS.map(sampleFileName)),
      ),
    )
    .orderBy(asc(page.createdAt));
  if (rows.length === 0) return null;
  return {
    pageSlug: rows.find((row) => row.pageSlug && isSampleSlug(row.pageSlug))?.pageSlug ?? null,
  };
}

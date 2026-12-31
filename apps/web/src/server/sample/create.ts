/**
 * «See it with sample data» (ADR 0304): leaves in the workspace a connection with an invented file,
 * a dataset over it and a published page. It goes through the same services as a person: the same
 * permissions, the same checks and the same audit. Nothing here is special afterwards.
 */
import {
  type Actor,
  AppError,
  assertCan,
  isAppError,
  type Logger,
  toPublicError,
  zoneClock,
} from "@mixto/core";
import { workspace } from "@mixto/db";
import { eq } from "drizzle-orm";
import type { Locale } from "@/i18n/locales";
import { numberedSlug } from "@/lib/page-editor/document";
import { type ConnectionTestDeps, createConnection, deleteConnection } from "../connections";
import {
  createDataset,
  type DatasetDeps,
  deleteDataset,
  openDraft,
  saveDraft,
  saveVersion,
} from "../datasets";
import { completeUpload, type FileDeps, loadUpload, putPart, startUpload } from "../files";
import { createPage, deletePage, type PageDeps, publishPageVersion } from "../pages";
import { sampleConnectorId } from "./connector";
import { SAMPLE_CONTENT, type SampleContent, sampleFileName } from "./content";
import { sampleDates, sampleFile } from "./file";
import { findSample } from "./find";
import { sampleDefinition, samplePage, sampleQuery, sampleTypes } from "./page";

export interface SampleDeps {
  /** What a connection and a file need: they are the same dependencies, and the test guard. */
  readonly files: FileDeps & ConnectionTestDeps;
  readonly datasets: DatasetDeps;
  readonly pages: PageDeps;
  readonly logger: Logger;
  readonly now?: () => Date;
  /** How many weeks of sales the file brings. Loading them is almost all the time this takes. */
  readonly weeks?: number;
}

export interface SampleInput {
  readonly workspaceId: string;
  /** The language of whoever asks: the names of the sample come out in it. */
  readonly locale: Locale;
  readonly signal?: AbortSignal | undefined;
}

/** How many names are tried if there is already a sample connection or page. */
const NAME_ATTEMPTS = 20;

/** Creates with the first free name. `create` receives the attempt, from 1. */
async function withFreeName<T>(
  takenReason: string,
  create: (attempt: number) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await create(attempt);
    } catch (error) {
      const taken = isAppError(error) && error.details.reason === takenReason;
      if (!taken || attempt === NAME_ATTEMPTS) throw error;
    }
  }
}

/** Somebody who asked at the same time finished first: theirs is the sample. */
class AnotherFinishedFirst extends Error {
  constructor(readonly pageSlug: string) {
    super("Another sample finished first");
  }
}

/**
 * Creates the sample and returns the address of its page, already published. If the workspace has it
 * already, it is that one: asking twice leaves no second copy.
 */
export async function createSample(
  deps: SampleDeps,
  actor: Actor,
  input: SampleInput,
): Promise<{ pageSlug: string }> {
  const { workspaceId, locale, signal } = input;
  // Before creating anything: with one of the three missing, half a sample would be left.
  assertCan(actor, "connection.manage", { type: "connection", workspaceId });
  assertCan(actor, "query.edit", { type: "query", workspaceId });
  assertCan(actor, "page.edit", { type: "page", workspaceId });
  const connectorId = sampleConnectorId(deps.files.registry);
  if (connectorId === undefined) {
    throw new AppError("not_found", "No installed connector takes a CSV file");
  }
  const already = await findSample(deps.files.db, workspaceId);
  if (already !== null && already.pageSlug !== null) return { pageSlug: already.pageSlug };
  const [space] = await deps.files.db
    .select({
      timezone: workspace.timezone,
      currency: workspace.currency,
      weekStart: workspace.weekStart,
    })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (!space) throw new AppError("not_found", "Workspace not found");

  const words = SAMPLE_CONTENT[locale];
  const now = (deps.now?.() ?? new Date()).getTime();
  const dates = sampleDates(zoneClock(space.timezone).dateAt(now), space.weekStart, deps.weeks);
  const bytes = new TextEncoder().encode(sampleFile(words, dates, space.currency));

  // What to undo, the last thing first, if a step fails.
  const undo: (() => Promise<void>)[] = [];
  try {
    const connection = await withFreeName("name_taken", (attempt) =>
      createConnection(deps.files, actor, {
        workspaceId,
        name: attempt === 1 ? words.connection : `${words.connection} (${attempt})`,
        connectorId,
        config: {},
      }),
    );
    const source = { workspaceId, connectionId: connection.id };
    undo.push(() => deleteConnection(deps.files, actor, source));
    const uploadId = await uploadFile(deps.files, actor, source, sampleFileName(words), bytes);
    // The name of a table belongs to the whole workspace, not to its connection.
    const table = await withFreeName("table_taken", async (attempt) => {
      const name = attempt === 1 ? words.table : `${words.table}_${attempt}`;
      await loadUpload(deps.files, actor, {
        ...source,
        uploadId,
        table: name,
        options: {},
        typeOverrides: sampleTypes(words),
        ...(signal === undefined ? {} : { signal }),
      });
      return name;
    });
    const content: SampleContent = { ...words, table };

    const dataset = await withFreeName("name_taken", (attempt) =>
      createDataset(deps.datasets, actor, {
        ...source,
        name: attempt === 1 ? content.dataset : `${content.dataset} (${attempt})`,
        description: content.datasetDescription,
        folder: content.folder,
      }),
    );
    const target = { workspaceId, datasetId: dataset.id };
    undo.push(() => deleteDataset(deps.datasets, actor, { ...target, confirm: true }));
    const draft = await openDraft(deps.datasets, actor, target);
    await saveDraft(deps.datasets, actor, {
      ...target,
      query: sampleQuery(content),
      definition: sampleDefinition(content, dates),
      expectedRevision: draft.revision,
    });
    await saveVersion(deps.datasets, actor, { ...target, publish: true });

    const created = await withFreeName("slug_taken", async (attempt) => {
      const other = await findSample(deps.files.db, workspaceId);
      if (other !== null && other.pageSlug !== null) throw new AnotherFinishedFirst(other.pageSlug);
      return createPage(deps.pages, actor, {
        workspaceId,
        name: content.page,
        slug: numberedSlug(content.pageSlug, attempt),
        folder: content.folder,
        icon: "trending-up",
        document: samplePage(content, dates, dataset.id),
        signal,
      });
    });
    const page = { workspaceId, pageId: created.page.id };
    undo.push(() => deletePage(deps.pages, actor, page));
    await publishPageVersion(deps.pages, actor, {
      ...page,
      versionId: created.version.id,
      signal,
    });
    return { pageSlug: created.page.slug };
  } catch (error) {
    for (const step of undo.toReversed()) {
      // What could not be undone stays in sight in its list, where it can be deleted by hand.
      await step().catch((failure: unknown) => {
        deps.logger.warn("sample.undo_failed", { code: toPublicError(failure).code });
      });
    }
    if (error instanceof AnotherFinishedFirst) return { pageSlug: error.pageSlug };
    throw error;
  }
}

/** Uploads the file in chunks, like the screen does. Returns its id. */
async function uploadFile(
  deps: FileDeps,
  actor: Actor,
  source: { workspaceId: string; connectionId: string },
  fileName: string,
  bytes: Uint8Array,
): Promise<string> {
  const { upload } = await startUpload(deps, actor, {
    ...source,
    fileName,
    size: bytes.byteLength,
  });
  const target = { ...source, uploadId: upload.id };
  for (let index = 0; index < upload.partCount; index += 1) {
    const from = index * upload.partSize;
    await putPart(deps, actor, {
      ...target,
      index,
      body: bytes.subarray(from, from + upload.partSize),
    });
  }
  await completeUpload(deps, actor, target);
  return upload.id;
}

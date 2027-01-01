/**
 * The shape of what goes into and comes out of the page routes (ADR 0159). The document travels as
 * plain JSON: whoever checks it is `validatePage`, which answers with the path and reason of each
 * error; this schema only takes care of the envelope.
 */
import { PAGE_ICONS, PAGE_MAX_BYTES, PAGE_MAX_VARIABLES, PAGE_NOTE_MAX_LENGTH } from "@mixto/core";
import { z } from "zod";
import type { ViewPage } from "./viewer/model";

/** The document at its cap, plus the envelope: name, address, folder and note. */
export const PAGE_MAX_BODY_BYTES = PAGE_MAX_BYTES + 16 * 1024;

const note = z
  .string()
  .max(PAGE_NOTE_MAX_LENGTH * 2)
  .nullish();

const icon = z.enum(PAGE_ICONS);

export const newPageInput = z.strictObject({
  name: z.string().max(1000),
  slug: z.string().max(1000),
  folder: z.string().max(2000).nullish(),
  icon: icon.nullish(),
  document: z.unknown(),
  note,
});

export const pageVersionInput = z.strictObject({
  document: z.unknown(),
  note,
  baseNumber: z.number().int().min(1),
});

/** What the viewer says of an opening (ADR 0401): who and when come from the session and the clock. */
export const pageOpenInput = z.strictObject({
  /** A day at most: what takes longer was left open, not loading. */
  readyMs: z.number().int().min(0).max(86_400_000).nullable(),
});

/** The name, folder and icon of the sheet (ADR 0252 and 0306). The address does not change. */
export const pageRenameInput = z.strictObject({
  name: z.string().max(1000),
  folder: z.string().max(2000).nullish(),
  /** `null` takes it away; without it, it stays as it is. */
  icon: icon.nullish(),
  /** The name and folder whoever changes saw: if they are already others, nothing is changed. */
  from: z.strictObject({ name: z.string().max(1000), folder: z.string().max(2000).nullable() }),
});

/** `retitled`: the page title followed the name in a new version, still unpublished. */
export const pageRenamedDto = z.strictObject({ retitled: z.boolean() });
/** The address a restored page came back with. */
export const pageRestoredDto = z.strictObject({ slug: z.string() });

/** With `baseNumber`, publishing is rejected if someone saved a newer version (ADR 0236). */
export const pagePublishInput = z.strictObject({
  baseNumber: z.number().int().min(1).optional(),
});

/**
 * What the person chose in the variables that are remembered (ADR 0178). Values go as plain JSON:
 * whoever checks them is the service, against the published version.
 */
export const pageStateInput = z.strictObject({
  versionId: z.uuid(),
  changes: z
    .record(z.string().max(40), z.unknown())
    .refine((changes) => Object.keys(changes).length <= PAGE_MAX_VARIABLES),
  forget: z.array(z.string().max(40)).max(PAGE_MAX_VARIABLES),
});

export const pageValidateInput = z.strictObject({
  document: z.unknown(),
  /** The page being edited, if it already exists: it serves for navigation to itself. */
  pageId: z.uuid().optional(),
});

/** The longest the address of the editor can be: there go the values of the variables. */
const SEARCH_MAX = 16 * 1024;

/** What is written and not saved, to see it drawn (ADR 0329). */
export const pageDraftInput = z.strictObject({
  document: z.unknown(),
  /** The part of the address after the `?`: the variables it is looked at with. */
  search: z.string().max(SEARCH_MAX),
});

/**
 * What is drawn of a document, or `null` if there is nothing to draw. It is the same the server
 * hands to its own screens, built field by field (`server/page-viewer.ts`).
 */
export const pageDraftDto = z.strictObject({
  view: z.custom<ViewPage>((value) => typeof value === "object" && value !== null).nullable(),
});

const problemDto = z.strictObject({
  path: z.string(),
  reason: z.string(),
  params: z.record(z.string(), z.unknown()),
});

const checkShape = {
  publishable: z.boolean(),
  problems: z.array(problemDto),
  warnings: z.array(problemDto),
};

export const pageCheckDto = z.strictObject(checkShape);
export const pageValidationDto = z.strictObject({ valid: z.boolean(), ...checkShape });

export const pageSummaryDto = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  folder: z.string().nullable(),
  /** The one it was given; without it, the common one. */
  icon: icon.optional(),
  published: z.strictObject({ versionId: z.uuid(), number: z.number().int() }).nullable(),
  latestNumber: z.number().int().nullable(),
});

const documentDto = z.record(z.string(), z.unknown());

export const pageDto = pageSummaryDto.extend({ document: documentDto.nullable() });

export const pageVersionSummaryDto = z.strictObject({
  id: z.uuid(),
  number: z.number().int(),
  schemaVersion: z.number().int(),
  note: z.string().nullable(),
  author: z.strictObject({ id: z.string(), name: z.string() }).nullable(),
  createdAt: z.iso.datetime(),
  published: z.boolean(),
});

export const pageVersionDto = pageVersionSummaryDto.extend({ document: documentDto });

export const savedPageVersionDto = z.strictObject({
  version: pageVersionSummaryDto,
  check: pageCheckDto,
});

export const createdPageDto = savedPageVersionDto.extend({ page: pageSummaryDto });

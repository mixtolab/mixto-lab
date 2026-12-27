/**
 * La forma de lo que entra y sale de las rutas de páginas (ADR 0159). El documento viaja como
 * JSON llano: quien lo revisa es `validatePage`, que responde con la ruta y la razón de cada
 * error; este esquema solo cuida el sobre.
 */
import { PAGE_MAX_BYTES, PAGE_MAX_VARIABLES, PAGE_NOTE_MAX_LENGTH } from "@mixto/core";
import { z } from "zod";

/** El documento en su tope, más el sobre: nombre, dirección, carpeta y nota. */
export const PAGE_MAX_BODY_BYTES = PAGE_MAX_BYTES + 16 * 1024;

const note = z
  .string()
  .max(PAGE_NOTE_MAX_LENGTH * 2)
  .nullish();

export const newPageInput = z.strictObject({
  name: z.string().max(1000),
  slug: z.string().max(1000),
  folder: z.string().max(2000).nullish(),
  document: z.unknown(),
  note,
});

export const pageVersionInput = z.strictObject({
  document: z.unknown(),
  note,
  baseNumber: z.number().int().min(1),
});

/** El nombre y la carpeta de la ficha (ADR 0252). La dirección no cambia. */
export const pageRenameInput = z.strictObject({
  name: z.string().max(1000),
  folder: z.string().max(2000).nullish(),
  /** El nombre y la carpeta que veía quien cambia: si ya son otros, no se cambia nada. */
  from: z.strictObject({ name: z.string().max(1000), folder: z.string().max(2000).nullable() }),
});

/** `retitled`: el título de la página siguió al nombre en una versión nueva, aún sin publicar. */
export const pageRenamedDto = z.strictObject({ retitled: z.boolean() });
/** La dirección con la que volvió una página restaurada. */
export const pageRestoredDto = z.strictObject({ slug: z.string() });

/** Con `baseNumber`, publicar se rechaza si alguien guardó una versión más nueva (ADR 0236). */
export const pagePublishInput = z.strictObject({
  baseNumber: z.number().int().min(1).optional(),
});

/**
 * Lo que la persona eligió en las variables que se recuerdan (ADR 0178). Los valores van como JSON
 * llano: quien los revisa es el servicio, contra la versión publicada.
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
  /** La página que se está editando, si ya existe: sirve para la navegación a sí misma. */
  pageId: z.uuid().optional(),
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

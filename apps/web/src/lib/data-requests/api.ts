/** The shape of what goes into and comes out of the routes of the requests about the data (ADR 0393). */
import {
  DATA_REQUEST_ANSWER_MAX_LENGTH,
  DATA_REQUEST_KINDS,
  DATA_REQUEST_NOTE_MAX_LENGTH,
  DATA_REQUEST_STATES,
  questionFormulasSchema,
} from "@mixto/core";
import { z } from "zod";

const note = z.string().trim().max(DATA_REQUEST_NOTE_MAX_LENGTH);
/** Columns and measures have names of their own source, which can be long. */
const part = z.string().min(1).max(500);

const about = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("dataset"), id: z.uuid(), part: part.optional() }),
  z.strictObject({ kind: z.literal("model"), id: z.uuid(), part: part.optional() }),
]);
export type RequestAbout = z.output<typeof about>;

export const newDataRequestInput = z.discriminatedUnion("kind", [
  /** Something that is not there yet. */
  z.strictObject({ kind: z.literal("data"), note: note.min(1), pageId: z.uuid().optional() }),
  /** Something of a table or of a model. */
  z.strictObject({
    kind: z.literal("change"),
    note: note.min(1),
    about,
    pageId: z.uuid().optional(),
  }),
  /** A measure of a page, for everybody, with the others of that page it is made with. */
  z
    .strictObject({
      kind: z.literal("measure"),
      note,
      modelId: z.uuid(),
      /** Which one of them it is. */
      name: z.string(),
      measures: questionFormulasSchema.refine((all) => Object.keys(all).length <= 50),
      pageId: z.uuid(),
    })
    .refine(({ name, measures }) => Object.hasOwn(measures, name)),
]);
export type NewDataRequest = z.input<typeof newDataRequestInput>;

export const dataRequestDecisionInput = z.strictObject({
  state: z.enum(["done", "declined"]),
  answer: z.string().trim().max(DATA_REQUEST_ANSWER_MAX_LENGTH).nullable().optional(),
  /** Adds the measure that is proposed to its model, published, in the same change. */
  add: z.literal(true).optional(),
});
export type DataRequestDecision = z.input<typeof dataRequestDecisionInput>;

export const dataRequestDto = z.strictObject({
  id: z.uuid(),
  kind: z.enum(DATA_REQUEST_KINDS),
  state: z.enum(DATA_REQUEST_STATES),
  note: z.string(),
  /** Who asks; `null` if they are no longer there. */
  askedBy: z.string().nullable(),
  own: z.boolean(),
  at: z.iso.datetime(),
  /** What it is about, while it is there. */
  about: z.strictObject({ kind: z.enum(["dataset", "model"]), id: z.uuid() }).nullable(),
  /** How it was called on asking, which stays even if it is deleted. */
  subject: z.string().nullable(),
  part: z.string().nullable(),
  partLabel: z.string().nullable(),
  page: z.strictObject({ id: z.uuid(), name: z.string() }).nullable(),
  /** What is proposed; `part` says which of them it is. */
  measures: questionFormulasSchema.nullable(),
  formula: z.string().nullable(),
  answer: z.string().nullable(),
  decidedBy: z.string().nullable(),
  decidedAt: z.iso.datetime().nullable(),
});
export type DataRequestDto = z.output<typeof dataRequestDto>;

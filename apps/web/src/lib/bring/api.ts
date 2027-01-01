/**
 * What goes in and out of the routes that bring a table and join it (ADR 0391). The server and the
 * screen use it, so it imports nothing from the server.
 */
import {
  CATALOG_MAX_PATH_DEPTH,
  CATALOG_NAME_MAX_LENGTH,
  DATASET_COLUMN_LABEL_MAX_LENGTH,
  DATASET_COLUMN_TYPES,
  DATASET_NAME_MAX_LENGTH,
} from "@mixto/core";
import { DATA_MODEL_NAME_MAX_LENGTH } from "@mixto/core/data-model";
import { z } from "zod";
import { rowLooks } from "@/lib/dataset-table/looks-api";

/** How many tables of each source are listed; the rest are found by writing. */
export const SOURCE_TABLES_SHOWN = 60;
/** How many rows are seen before bringing a table. */
export const SEEN_ROWS = 1000;

const uuid = z.uuid();
const count = z.number().int().min(0);
const path = z
  .array(z.string().min(1).max(CATALOG_NAME_MAX_LENGTH))
  .min(1)
  .max(CATALOG_MAX_PATH_DEPTH);
const columnName = z.string().min(1).max(CATALOG_NAME_MAX_LENGTH);
const confirmRead = z.strictObject({ bytesRead: z.number().min(0).nullable() });
const localized = z.strictObject({ es: z.string(), en: z.string() });

// ── What there is to bring ─────────────────────────────────────────────────────────────

const sourceTable = z.strictObject({
  path,
  name: z.string(),
  /** More or less, if the source says so without counting them. */
  rows: count.nullable(),
  /** The table it already is here. */
  datasetId: uuid.nullable(),
});
export type SourceTable = z.output<typeof sourceTable>;

const bringSource = z.strictObject({
  id: uuid,
  name: z.string(),
  /** What its connector is called; its key if it is not installed. */
  kind: localized,
  family: z.string().nullable(),
  /**
   * `unread`: what it has was never read. `partial`: whoever asks does not see all of it, and only
   * who does can bring from it. `missing`: its connector is not installed.
   */
  state: z.enum(["ready", "unread", "partial", "missing"]),
  tables: z.array(sourceTable),
  /** How many there are of what was asked for. */
  total: count,
  /** More tables come in with a file, or are asked for in its own screen. */
  adds: z.enum(["upload", "screen"]).nullable(),
});
export type BringSource = z.output<typeof bringSource>;

export const bringSourcesDto = z.strictObject({ sources: z.array(bringSource) });
export type BringSources = z.output<typeof bringSourcesDto>;

// ── One of them, before bringing it ────────────────────────────────────────────────────

/** A table of the workspace, or one of a source that is not in it yet. */
const joinable = z.union([
  z.strictObject({ datasetId: uuid }),
  z.strictObject({ connectionId: uuid, path }),
]);
export type Joinable = z.output<typeof joinable>;

export const seenTableInput = z.strictObject({
  table: joinable,
  /** The person asks for its rows, even if the source charges for it. */
  asked: z.boolean().default(false),
  confirmRead: confirmRead.optional(),
  /** Only the rows that say this, looked for in all of them (ADR 0392). */
  looks: rowLooks.optional(),
});
export type SeenTableInput = z.input<typeof seenTableInput>;

const tableColumn = z.strictObject({ name: z.string(), type: z.enum(DATASET_COLUMN_TYPES) });

export const seenTableDto = z.strictObject({
  name: z.string(),
  /** The table it already is here. */
  datasetId: uuid.nullable(),
  columns: z.array(tableColumn),
  /** `null`: the source charges for reading, and nobody asked for it yet. */
  rows: z.array(z.array(z.unknown())).nullable(),
  /** There are more than these. */
  more: z.boolean(),
  /** Some of its rows can be looked for in all of them, where they are. */
  findable: z.boolean(),
  /** How many it has in all, if it is known without counting them. */
  count: count.nullable(),
});
export type SeenTable = z.output<typeof seenTableDto>;

// ── How it joins with the others ───────────────────────────────────────────────────────

/** With how many tables one is compared on its own; any other is compared when it is chosen. */
export const TABLES_COMPARED = 12;

export const joinProposalsInput = z.strictObject({
  table: joinable,
  /** The model that is being worked with: its tables are looked at first. */
  modelId: uuid.nullable().default(null),
  /** Only this table, and with `columns`, only those two: the person chose it. */
  only: z
    .strictObject({
      datasetId: uuid,
      columns: z.strictObject({ own: columnName, other: columnName }).optional(),
    })
    .optional(),
  /** Only with these, joined or not in some model: those of the map somebody is drawing. */
  among: z.array(uuid).max(TABLES_COMPARED).optional(),
  asked: z.boolean().default(false),
});
export type JoinProposalsInput = z.input<typeof joinProposalsInput>;

const joinColumn = z.strictObject({ name: z.string(), label: z.string().nullable() });

/** Where the two are left together. */
const joinPlace = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("model"), id: uuid, name: z.string() }),
  z.strictObject({ kind: z.literal("new") }),
]);

const joinProposal = z.strictObject({
  datasetId: uuid,
  name: z.string(),
  own: joinColumn,
  other: joinColumn,
  /**
   * The side where each value is once, which is the one that is looked up. `null`: in neither, and
   * joining them would count rows more than once.
   */
  one: z.enum(["own", "other"]).nullable(),
  /** Of the rows that look up: how many were looked at, how many were found, and if they are all. */
  reviewed: count,
  matched: count,
  whole: z.boolean(),
  /** Enough rows are found to offer it. */
  fits: z.boolean(),
  into: joinPlace,
  /** The tables that have to keep a copy to be read together: they come from different sources. */
  copies: z.array(z.strictObject({ datasetId: uuid.nullable(), name: z.string() })),
});
export type JoinProposal = z.output<typeof joinProposal>;

export const joinProposalsDto = z.strictObject({
  /** The best first. */
  proposals: z.array(joinProposal),
  /** Which one can be proposed on its own; `null` with a draw, or if none says enough. */
  best: count.nullable(),
  /** Counting reads a source that charges for it: nobody asked for it yet. */
  costs: z.boolean(),
  /** One does not fit in a reading, and was only compared by its names: nobody asked for more yet. */
  large: z.boolean(),
  /** The tables it could be joined with, for whoever wants to choose. */
  others: z.array(
    z.strictObject({
      datasetId: uuid,
      name: z.string(),
      /** They are already joined. */
      joined: z.boolean(),
      columns: z.array(joinColumn.extend({ type: z.enum(DATASET_COLUMN_TYPES) })),
    }),
  ),
  /** Those of the table itself. */
  columns: z.array(joinColumn.extend({ type: z.enum(DATASET_COLUMN_TYPES) })),
});
export type JoinProposals = z.output<typeof joinProposalsDto>;

// ── Bringing it and joining it ─────────────────────────────────────────────────────────

const joinInput = z.strictObject({
  datasetId: uuid,
  own: columnName,
  other: columnName,
  one: z.enum(["own", "other"]),
  /** A model that is there, or what the new one is called. */
  into: z.union([
    z.strictObject({ id: uuid }),
    z.strictObject({ name: z.string().min(1).max(DATA_MODEL_NAME_MAX_LENGTH) }),
  ]),
  /** What the date their tables share is called, in the language of whoever joins them. */
  dateLabel: z.string().min(1).max(DATASET_COLUMN_LABEL_MAX_LENGTH),
});
export type JoinInput = z.output<typeof joinInput>;

export const bringInput = z.strictObject({
  table: joinable,
  /** Without it, the one of the table, with a number if it is taken. */
  name: z.string().min(1).max(DATASET_NAME_MAX_LENGTH).optional(),
  join: joinInput.optional(),
  confirmRead: confirmRead.optional(),
});
export type BringInput = z.input<typeof bringInput>;

export const broughtDto = z.strictObject({
  datasetId: uuid,
  name: z.string(),
  model: z.strictObject({ id: uuid, name: z.string(), made: z.boolean() }).nullable(),
});
export type Brought = z.output<typeof broughtDto>;

/** What a table is called at first: as it is in its source, with its words apart. */
export function tableTitle(name: string): string {
  const words = name.replace(/[_\s]+/gu, " ").trim();
  const title = words === "" ? name : words.charAt(0).toLocaleUpperCase() + words.slice(1);
  return title.slice(0, DATASET_NAME_MAX_LENGTH);
}

/**
 * The options of a resource in the form the connector uses them. They arrive already validated and
 * with their default values: the contract does it before calling `read` (ADR 0066). Here they are
 * read again to have each value with its type.
 *
 * The `auto` format is decided by the extension of the file name; one that is not recognized is not
 * guessed: the person chooses the format.
 */
import { parseFieldValues, SourceError } from "@mixto/connectors";
import {
  type FileOptions,
  fileKindOf,
  fileOptionsOf,
  JSON_FILE_EXTENSIONS,
  JSON_LINES_FILE_EXTENSIONS,
  TEXT_FILE_EXTENSIONS,
  WORKBOOK_FILE_EXTENSIONS,
} from "@mixto/source-kit/file-options";
import { FILE_FORMATS, type FileFormat, REMOTE_FILE_RESOURCE_FIELDS } from "./manifest";

/** How a file is read, already decided. */
export type ReadFormat = Exclude<FileFormat, "auto">;

export interface ResourceSettings {
  /** The name within the connection's place. Empty if the connection is a link to a file. */
  readonly file: string;
  readonly format: FileFormat;
  readonly fileOptions: FileOptions;
}

export function resourceSettingsOf(options: unknown): ResourceSettings {
  const parsed = parseFieldValues(REMOTE_FILE_RESOURCE_FIELDS, options);
  if (!parsed.ok) throw new SourceError("configuration", "The resource options are not valid");
  const { values } = parsed;
  const format = values.format;
  return {
    file: typeof values.file === "string" ? values.file.trim() : "",
    format: (FILE_FORMATS as readonly unknown[]).includes(format) ? (format as FileFormat) : "auto",
    fileOptions: fileOptionsOf(values),
  };
}

/** The extensions recognized in automatic. */
const KNOWN_EXTENSIONS = [
  ...TEXT_FILE_EXTENSIONS,
  ...WORKBOOK_FILE_EXTENSIONS,
  ...JSON_FILE_EXTENSIONS,
  ...JSON_LINES_FILE_EXTENSIONS,
];

/** The format with which the file `name` is read. */
export function readFormatOf(format: FileFormat, name: string): ReadFormat {
  if (format !== "auto") return format;
  const kind = fileKindOf(name);
  if (kind === "workbook") return "excel";
  if (kind !== undefined) return kind;
  throw new SourceError("configuration", "The format of the file is not known by its name", {
    sourceMessage: `choose the format: the extension is not one of ${KNOWN_EXTENSIONS.join(", ")}`,
  });
}

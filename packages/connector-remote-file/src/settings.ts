/**
 * Las opciones de un recurso en la forma en que las usa el conector. Llegan ya validadas y con sus
 * valores por defecto: lo hace el contrato antes de llamar a `read` (ADR 0066). Aquí se leen de
 * nuevo para tener cada valor con su tipo.
 *
 * El formato `auto` se decide por la extensión del nombre del archivo; uno que no se reconoce no se
 * adivina: la persona elige el formato.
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

/** Cómo se lee un archivo, ya decidido. */
export type ReadFormat = Exclude<FileFormat, "auto">;

export interface ResourceSettings {
  /** El nombre dentro del lugar de la conexión. Vacío si la conexión es un enlace a un archivo. */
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

/** Las extensiones que se reconocen en automático. */
const KNOWN_EXTENSIONS = [
  ...TEXT_FILE_EXTENSIONS,
  ...WORKBOOK_FILE_EXTENSIONS,
  ...JSON_FILE_EXTENSIONS,
  ...JSON_LINES_FILE_EXTENSIONS,
];

/** El formato con que se lee el archivo `name`. */
export function readFormatOf(format: FileFormat, name: string): ReadFormat {
  if (format !== "auto") return format;
  const kind = fileKindOf(name);
  if (kind === "workbook") return "excel";
  if (kind !== undefined) return kind;
  throw new SourceError("configuration", "The format of the file is not known by its name", {
    sourceMessage: `choose the format: the extension is not one of ${KNOWN_EXTENSIONS.join(", ")}`,
  });
}

/**
 * The options of a resource in the form the reader uses them. They arrive already validated and
 * with their default values: the contract does it before calling `read` (ADR 0066). Here they are
 * read again to have each value with its type.
 */
import { type FieldValues, parseFieldValues, SourceError } from "@mixto/connectors";
import { ONLINE_SPREADSHEET_RESOURCE_FIELDS } from "./manifest";

export interface ResourceSettings {
  readonly spreadsheet: string;
  readonly sheet: string;
  readonly range: string;
  readonly header: boolean;
}

function textOf(values: FieldValues, key: string): string {
  const value = values[key];
  return typeof value === "string" ? value : "";
}

export function resourceSettingsOf(options: unknown): ResourceSettings {
  const parsed = parseFieldValues(ONLINE_SPREADSHEET_RESOURCE_FIELDS, options);
  if (!parsed.ok) throw new SourceError("configuration", "The resource options are not valid");
  const { values } = parsed;
  return {
    spreadsheet: textOf(values, "spreadsheet"),
    sheet: textOf(values, "sheet"),
    range: textOf(values, "range"),
    header: values.header !== false,
  };
}

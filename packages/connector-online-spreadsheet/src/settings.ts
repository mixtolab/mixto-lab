/**
 * Las opciones de un recurso en la forma en que las usa el lector. Llegan ya validadas y con sus
 * valores por defecto: lo hace el contrato antes de llamar a `read` (ADR 0066). Aquí se leen de
 * nuevo para tener cada valor con su tipo.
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

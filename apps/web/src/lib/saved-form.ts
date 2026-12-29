/**
 * What is typed in the form of a saved dataset (ADR 0269) and what that means. An empty limit is
 * "that of the installation"; an undeclared freshness warns of nothing.
 */
import { type DurationUnit, joinDuration, splitDuration } from "./cache-api";
import type { SavedDatasetDto, SavedSettingsDto } from "./saved-api";

const MB = 1024 * 1024;

export interface SavedFormState {
  enabled: boolean;
  maxRows: string;
  /** In megabytes, as it is shown. */
  maxSize: string;
  /** Empty: not declared. */
  expectedAmount: string;
  expectedUnit: DurationUnit;
  fallback: SavedSettingsDto["fallback"];
}

export type SavedFormField = "maxRows" | "maxSize" | "expectedAmount";

export function savedFormOf(settings: SavedSettingsDto): SavedFormState {
  const { maxRows, maxBytes, expectedSeconds } = settings;
  const expected = expectedSeconds === null ? null : splitDuration(expectedSeconds);
  return {
    enabled: settings.enabled,
    maxRows: maxRows === null ? "" : String(maxRows),
    maxSize: maxBytes === null ? "" : String(maxBytes / MB),
    expectedAmount: expected === null ? "" : String(expected.amount),
    expectedUnit: expected?.unit ?? "hours",
    fallback: settings.fallback,
  };
}

/** What the form says, or which fields are not valid. */
export function savedFromForm(
  form: SavedFormState,
  limits: Pick<SavedDatasetDto["ceilings"], "maxRows" | "maxBytes">,
): { settings: SavedSettingsDto } | { invalid: SavedFormField[] } {
  const invalid: SavedFormField[] = [];
  const read = (field: SavedFormField, factor: number, max: number): number | null => {
    const text = form[field].trim();
    if (text === "") return null;
    const value = Math.round(Number(text) * factor);
    // Rows and duration go whole; the size admits half a megabyte.
    const whole = field === "maxSize" || Number.isInteger(Number(text));
    if (Number.isSafeInteger(value) && whole && value >= 1 && value <= max) return value;
    invalid.push(field);
    return null;
  };
  const settings: SavedSettingsDto = {
    enabled: form.enabled,
    maxRows: read("maxRows", 1, limits.maxRows),
    maxBytes: read("maxSize", MB, limits.maxBytes),
    // Freshness is decided by whoever edits: it has no cap.
    expectedSeconds: read(
      "expectedAmount",
      joinDuration(1, form.expectedUnit),
      Number.MAX_SAFE_INTEGER,
    ),
    fallback: form.fallback,
  };
  return invalid.length > 0 ? { invalid } : { settings };
}

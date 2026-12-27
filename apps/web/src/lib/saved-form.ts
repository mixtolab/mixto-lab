/**
 * Lo que se escribe en el formulario de un dataset guardado (ADR 0269) y lo que eso quiere decir.
 * Un límite vacío es "el de la instalación"; una frescura sin declarar no avisa nada.
 */
import { type DurationUnit, joinDuration, splitDuration } from "./cache-api";
import type { SavedDatasetDto, SavedSettingsDto } from "./saved-api";

const MB = 1024 * 1024;

export interface SavedFormState {
  enabled: boolean;
  maxRows: string;
  /** En megabytes, como se muestra. */
  maxSize: string;
  /** Vacía: no se declara. */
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

/** Lo que dice el formulario, o qué campos no valen. */
export function savedFromForm(
  form: SavedFormState,
  limits: Pick<SavedDatasetDto["ceilings"], "maxRows" | "maxBytes">,
): { settings: SavedSettingsDto } | { invalid: SavedFormField[] } {
  const invalid: SavedFormField[] = [];
  const read = (field: SavedFormField, factor: number, max: number): number | null => {
    const text = form[field].trim();
    if (text === "") return null;
    const value = Math.round(Number(text) * factor);
    // Las filas y la duración van enteras; el tamaño admite medio megabyte.
    const whole = field === "maxSize" || Number.isInteger(Number(text));
    if (Number.isSafeInteger(value) && whole && value >= 1 && value <= max) return value;
    invalid.push(field);
    return null;
  };
  const settings: SavedSettingsDto = {
    enabled: form.enabled,
    maxRows: read("maxRows", 1, limits.maxRows),
    maxBytes: read("maxSize", MB, limits.maxBytes),
    // La frescura la decide quien edita: no tiene tope.
    expectedSeconds: read(
      "expectedAmount",
      joinDuration(1, form.expectedUnit),
      Number.MAX_SAFE_INTEGER,
    ),
    fallback: form.fallback,
  };
  return invalid.length > 0 ? { invalid } : { settings };
}

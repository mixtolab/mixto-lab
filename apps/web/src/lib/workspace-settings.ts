/**
 * Ajustes de un espacio de trabajo: nombre, dirección (slug), zona horaria, idioma, moneda e
 * inicio de semana. Los usa el primer arranque (tarea 6) y la pantalla de ajustes (tarea 9).
 *
 * Ninguna zona horaria ni moneda va fija: las listas salen de los datos de idioma del motor
 * (Intl), y los valores por defecto del formulario salen del navegador de quien lo llena.
 */
import { isFormatLocale, isKnownTimeZone, isZoneName } from "@mixto/core";
import { z } from "zod";
import { LOCALES } from "@/i18n/locales";

/** Igual que la regla de la base (`workspace_slug_check`). */
export const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/;

/**
 * Zona horaria que el motor reconoce (incluye alias como UTC), y por su nombre: un desfase no se
 * guarda. La pregunta el lector de zonas de `@mixto/core`, el mismo que después la lee (ADR 0187).
 */
export function isTimeZone(value: string): boolean {
  return value.length > 0 && value.length <= 64 && isZoneName(value) && isKnownTimeZone(value);
}

/** Código de moneda ISO 4217 que el motor reconoce. */
export function isCurrency(value: string): boolean {
  return /^[A-Z]{3}$/.test(value) && Intl.supportedValuesOf("currency").includes(value);
}

/** Dirección sugerida a partir del nombre: sin tildes, en minúsculas y con guiones. */
export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
}

/**
 * Los mensajes de error son claves de idioma bajo `forms.errors`, no textos: la pantalla los
 * traduce.
 */
export const workspaceSettingsSchema = z.object({
  name: z.string().trim().min(1, "required").max(80, "tooLong"),
  slug: z.string().trim().toLowerCase().regex(SLUG_PATTERN, "slug"),
  timezone: z.string().refine(isTimeZone, "timezone"),
  locale: z.enum(LOCALES, { error: "locale" }),
  /** `null`: nadie eligió un formato, y se escribe como en el idioma del espacio. */
  formatLocale: z.string().refine(isFormatLocale, "formatLocale").nullable(),
  currency: z.string().trim().toUpperCase().refine(isCurrency, "currency"),
  weekStart: z.coerce
    .number({ error: "weekStart" })
    .int("weekStart")
    .min(1, "weekStart")
    .max(7, "weekStart"),
});

export type WorkspaceSettings = z.infer<typeof workspaceSettingsSchema>;

/** Campo con error y la clave del mensaje, para devolver a la pantalla. */
export type FieldErrors = Partial<Record<string, string>>;

export function fieldErrors(error: z.ZodError): FieldErrors {
  const out: FieldErrors = {};
  for (const issue of error.issues) {
    const field = String(issue.path[0] ?? "form");
    out[field] ??= issue.message;
  }
  return out;
}

/** Lee los ajustes de un formulario enviado. */
export function settingsFromForm(form: FormData): Record<string, unknown> {
  const get = (key: string) => {
    const v = form.get(key);
    return typeof v === "string" ? v : "";
  };
  return {
    name: get("name"),
    slug: get("slug"),
    timezone: get("timezone"),
    locale: get("locale"),
    // Vacío es "como el idioma": no se guarda ningún formato que nadie eligió.
    formatLocale: get("formatLocale") || null,
    currency: get("currency"),
    weekStart: get("weekStart"),
  };
}

/**
 * Settings of a workspace: name, address (slug), time zone, language, currency and start of week.
 * First run (task 6) and the settings screen (task 9) use them.
 *
 * No time zone or currency is fixed: the lists come from the engine's language data (Intl), and the
 * form defaults come from the browser of whoever fills it.
 */
import { isFormatLocale, isKnownTimeZone, isZoneName } from "@mixto/core";
import { z } from "zod";
import { LOCALES } from "@/i18n/locales";

/** The same as the database rule (`workspace_slug_check`). */
export const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/;

/**
 * Time zone the engine recognizes (includes aliases such as UTC), and by its name: an offset is not
 * saved. The zone reader of `@mixto/core` asks the question, the same one that reads it afterwards
 * (ADR 0187).
 */
export function isTimeZone(value: string): boolean {
  return value.length > 0 && value.length <= 64 && isZoneName(value) && isKnownTimeZone(value);
}

/** ISO 4217 currency code the engine recognizes. */
export function isCurrency(value: string): boolean {
  return /^[A-Z]{3}$/.test(value) && Intl.supportedValuesOf("currency").includes(value);
}

/** Address suggested from the name: without accents, in lowercase and with hyphens. */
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
 * Error messages are language keys under `forms.errors`, not texts: the screen translates them.
 */
export const workspaceSettingsSchema = z.object({
  name: z.string().trim().min(1, "required").max(80, "tooLong"),
  slug: z.string().trim().toLowerCase().regex(SLUG_PATTERN, "slug"),
  timezone: z.string().refine(isTimeZone, "timezone"),
  locale: z.enum(LOCALES, { error: "locale" }),
  /** `null`: nobody chose a format, and it is written as in the workspace language. */
  formatLocale: z.string().refine(isFormatLocale, "formatLocale").nullable(),
  currency: z.string().trim().toUpperCase().refine(isCurrency, "currency"),
  weekStart: z.coerce
    .number({ error: "weekStart" })
    .int("weekStart")
    .min(1, "weekStart")
    .max(7, "weekStart"),
});

export type WorkspaceSettings = z.infer<typeof workspaceSettingsSchema>;

/** Field with an error and the message key, to return to the screen. */
export type FieldErrors = Partial<Record<string, string>>;

export function fieldErrors(error: z.ZodError): FieldErrors {
  const out: FieldErrors = {};
  for (const issue of error.issues) {
    const field = String(issue.path[0] ?? "form");
    out[field] ??= issue.message;
  }
  return out;
}

/** Reads the settings of a submitted form. */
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
    // Empty is "like the language": no format nobody chose is saved.
    formatLocale: get("formatLocale") || null,
    currency: get("currency"),
    weekStart: get("weekStart"),
  };
}

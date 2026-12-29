"use client";

import { useMessages, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { inputClass } from "./classes";

/** Is it a known error key? What does not fit is shown as a generic error. */
function useErrorKey() {
  const errors = useMessages().forms.errors;
  return (key: string | undefined): keyof typeof errors | null =>
    key && Object.hasOwn(errors, key) ? (key as keyof typeof errors) : null;
}

export { inputClass };

/**
 * Form field with its label, an optional help and the error. The error arrives as a language key
 * under `forms.errors`.
 */
export function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  children: ReactNode;
}) {
  const t = useTranslations("forms.errors");
  const known = useErrorKey()(error);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-body font-emphasis">
        {label}
      </label>
      {children}
      {hint && !error ? (
        <p id={`${id}-hint`} className="text-caption text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-caption text-danger">
          {t(known ?? "invalid")}
        </p>
      ) : null}
    </div>
  );
}

/** Accessibility attributes of a control according to its error and its help. */
export function describedBy(id: string, error: string | undefined, hint?: string) {
  const ids = [error ? `${id}-error` : null, hint && !error ? `${id}-hint` : null].filter(Boolean);
  return {
    "aria-invalid": error ? true : undefined,
    "aria-describedby": ids.length > 0 ? ids.join(" ") : undefined,
  } as const;
}

/** Error message of the whole form (not of a field). */
export function FormError({ error }: { error?: string | undefined }) {
  const t = useTranslations("forms.errors");
  const known = useErrorKey()(error);
  if (!error) return null;
  return (
    <p role="alert" className="rounded-theme border border-danger px-3 py-2 text-body text-danger">
      {t(known ?? "unexpected")}
    </p>
  );
}

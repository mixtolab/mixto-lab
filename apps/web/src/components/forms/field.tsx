"use client";

import { useMessages, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { inputClass } from "./classes";

/** ¿Es una clave de error conocida? Lo que no calce se muestra como un error genérico. */
function useErrorKey() {
  const errors = useMessages().forms.errors;
  return (key: string | undefined): keyof typeof errors | null =>
    key && Object.hasOwn(errors, key) ? (key as keyof typeof errors) : null;
}

export { inputClass };

/**
 * Campo de formulario con su etiqueta, una ayuda opcional y el error. El error llega como clave
 * de idioma bajo `forms.errors`.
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

/** Atributos de accesibilidad de un control según su error y su ayuda. */
export function describedBy(id: string, error: string | undefined, hint?: string) {
  const ids = [error ? `${id}-error` : null, hint && !error ? `${id}-hint` : null].filter(Boolean);
  return {
    "aria-invalid": error ? true : undefined,
    "aria-describedby": ids.length > 0 ? ids.join(" ") : undefined,
  } as const;
}

/** Mensaje de error de todo el formulario (no de un campo). */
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

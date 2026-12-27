"use client";

/**
 * El catálogo de estados (D5) con sus textos en el idioma de la persona. Quien muestra un dato usa
 * este componente y dice solo qué estado es; no dibuja uno propio.
 */
import { DataState, type DataStateKind } from "@mixto/ui";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { buttonSecondary } from "@/components/forms/classes";

export function AppDataState({
  kind,
  onRetry,
  title,
  body,
  action,
  fill,
}: {
  kind: DataStateKind;
  /** Con esto, el estado de error ofrece intentar de nuevo. */
  onRetry?: () => void;
  /** Otro título, ya traducido, cuando el común diría algo que no pasó (el error de un widget). */
  title?: string;
  /** Un texto más preciso que el común, ya traducido (la acción que sugiere una clase de error). */
  body?: string;
  action?: ReactNode;
  /** Ocupa el espacio que le da quien lo contiene, sin pedir el suyo (la celda de un widget). */
  fill?: boolean;
}) {
  const t = useTranslations("dataStates");
  const retry =
    kind === "error" && onRetry ? (
      <button type="button" onClick={onRetry} className={buttonSecondary}>
        {t("error.action")}
      </button>
    ) : undefined;
  return (
    <DataState
      kind={kind}
      title={title ?? t(`${kind}.title`)}
      body={body ?? (kind === "loading" ? undefined : t(`${kind}.body`))}
      action={action ?? retry}
      {...(fill ? { fill } : {})}
    />
  );
}

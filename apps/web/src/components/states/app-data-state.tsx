"use client";

/**
 * The state catalog (D5) with its texts in the person's language. Whoever shows a piece of data
 * uses this component and only says which state it is; they do not draw one of their own.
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
  /** With this, the error state offers to try again. */
  onRetry?: () => void;
  /**
   * Another title, already translated, when the common one would say something that did not happen
   * (the error of a widget).
   */
  title?: string;
  /**
   * A more precise text than the common one, already translated (the action an error class
   * suggests).
   */
  body?: string;
  action?: ReactNode;
  /**
   * It takes up the space whoever contains it gives, without asking for its own (the cell of a
   * widget).
   */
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

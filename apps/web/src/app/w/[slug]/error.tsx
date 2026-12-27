"use client";

import { useTranslations } from "next-intl";
import { buttonPrimary, StatePanel } from "@/components/state-panel";

/** Error dentro de un espacio: el armazón sigue visible y se puede reintentar. */
export default function WorkspaceError({ reset }: { error: Error; reset: () => void }) {
  const t = useTranslations("states");
  return (
    <StatePanel
      role="alert"
      title={t("errorTitle")}
      body={t("errorBody")}
      action={
        <button type="button" onClick={reset} className={buttonPrimary}>
          {t("retry")}
        </button>
      }
    />
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { buttonSecondary } from "@/components/state-panel";
import { callApi } from "@/lib/api-client";

const dangerButton =
  "inline-flex h-control items-center justify-center rounded-theme bg-danger px-4 text-body font-emphasis text-danger-foreground hover:opacity-90 disabled:opacity-50";

/** Eliminar una conexión. Pide una segunda confirmación en la pantalla antes de hacerlo. */
export function DeleteConnection({
  slug,
  connectionId,
  name,
}: {
  slug: string;
  connectionId: string;
  name: string;
}) {
  const t = useTranslations("connections");
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<
    "forbidden" | "notFound" | "unexpected" | "loading" | { inUse: number | null } | null
  >(null);
  const list = `/w/${encodeURIComponent(slug)}/connections`;

  async function remove() {
    setPending(true);
    setFailed(null);
    const result = await callApi(
      `/api/w/${encodeURIComponent(slug)}/connections/${encodeURIComponent(connectionId)}`,
      { method: "DELETE" },
    );
    if (result.ok) {
      router.push(list);
      router.refresh();
      return;
    }
    setPending(false);
    const kind = result.problem.kind;
    if (kind === "not_found") {
      // Ya no existe: volver a la lista es lo que la persona quería.
      router.push(list);
      router.refresh();
      return;
    }
    if (result.problem.kind === "in_use") {
      setFailed({ inUse: result.problem.datasets });
      return;
    }
    setFailed(kind === "forbidden" ? "forbidden" : kind === "loading" ? "loading" : "unexpected");
  }

  if (!confirming) {
    return (
      <button type="button" onClick={() => setConfirming(true)} className={buttonSecondary}>
        {t("delete.button")}
      </button>
    );
  }
  return (
    <div role="alertdialog" aria-label={t("delete.button")} className="flex flex-col gap-3">
      <p className="text-body">{t("delete.confirm", { name })}</p>
      {failed ? (
        <p role="alert" className="text-body text-danger">
          {typeof failed === "string"
            ? t(`errors.${failed}`)
            : failed.inUse === null
              ? t("errors.inUseUnknown")
              : t("errors.inUse", { count: failed.inUse })}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          disabled={pending}
          onClick={() => void remove()}
          className={dangerButton}
        >
          {pending ? t("delete.deleting") : t("delete.yes")}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => setConfirming(false)}
          className={buttonSecondary}
        >
          {t("delete.cancel")}
        </button>
      </div>
    </div>
  );
}

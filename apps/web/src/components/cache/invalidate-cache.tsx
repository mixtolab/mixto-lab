"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { buttonSecondary } from "@/components/state-panel";
import { callApi } from "@/lib/api-client";

/** Hasta dónde invalida el botón. Cada alcance tiene sus textos en `cacheInvalidate`. */
export type InvalidateScope = "dataset" | "connection" | "all";

/** Lo que dice quien invalida: salió bien, o no por qué. */
export type InvalidateOutcome = { ok: true } | { ok: false; reason: "forbidden" | "other" };

/**
 * El botón de invalidar la caché (ADR 0043): dice qué invalida, pide la invalidación y cuenta
 * cómo salió. Quien lo usa pone cómo se pide (`run`); los textos salen de las claves de idioma.
 */
export function InvalidateCache({
  scope,
  run,
}: {
  scope: InvalidateScope;
  run: () => Promise<InvalidateOutcome>;
}) {
  const t = useTranslations("cacheInvalidate");
  const [state, setState] = useState<"idle" | "running" | "done" | "forbidden" | "failed">("idle");

  async function invalidate() {
    setState("running");
    const outcome = await run();
    setState(outcome.ok ? "done" : outcome.reason === "forbidden" ? "forbidden" : "failed");
  }

  return (
    <div className="flex max-w-xl flex-col gap-2">
      <p className="text-body text-muted-foreground">{t(`${scope}.body`)}</p>
      <div className="flex items-center gap-3">
        <button
          type="button"
          disabled={state === "running"}
          onClick={() => void invalidate()}
          className={buttonSecondary}
        >
          {state === "running" ? t("running") : t(`${scope}.button`)}
        </button>
        {state === "done" ? (
          <span role="status" className="text-body text-muted-foreground">
            {t("done")}
          </span>
        ) : null}
        {state === "forbidden" || state === "failed" ? (
          <span role="alert" className="text-body text-danger">
            {t(state)}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** El mismo botón, para quien lo pide con una llamada a una ruta del espacio. */
export function InvalidateCacheByUrl({ scope, url }: { scope: InvalidateScope; url: string }) {
  return (
    <InvalidateCache
      scope={scope}
      run={async () => {
        const result = await callApi(url, { method: "POST" });
        if (result.ok) return { ok: true };
        return { ok: false, reason: result.problem.kind === "forbidden" ? "forbidden" : "other" };
      }}
    />
  );
}

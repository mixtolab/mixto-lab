"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { buttonSecondary } from "@/components/state-panel";
import { callApi } from "@/lib/api-client";

/** How far the button invalidates. Each scope has its texts in `cacheInvalidate`. */
export type InvalidateScope = "dataset" | "connection" | "all";

/** What whoever invalidates says: it went well, or why not. */
export type InvalidateOutcome = { ok: true } | { ok: false; reason: "forbidden" | "other" };

/**
 * The button to invalidate the cache (ADR 0043): it says what it invalidates, asks for the
 * invalidation and tells how it went. Whoever uses it sets how it is asked (`run`); the texts come
 * from the language keys.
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
      <p className="text-caption text-muted-foreground">{t(`${scope}.body`)}</p>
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

/** The same button, for whoever asks with a call to a route of the workspace. */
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

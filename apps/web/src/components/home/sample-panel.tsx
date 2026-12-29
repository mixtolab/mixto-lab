"use client";

import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { buttonPrimary } from "@/components/state-panel";
import { toLocale } from "@/i18n/locales";
import { callApi } from "@/lib/api-client";
import { pageHref } from "@/lib/page-href";
import { createdSampleDto } from "@/lib/sample-api";

/** Offers a page with invented data, for whoever still has none (ADR 0304). */
export function SamplePanel({ slug }: { slug: string }) {
  const t = useTranslations("home.sample");
  const locale = toLocale(useLocale());
  const router = useRouter();
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const busy = state === "busy";

  async function create() {
    setState("busy");
    const answer = await callApi(`/api/w/${encodeURIComponent(slug)}/sample`, {
      method: "POST",
      body: { locale },
    });
    const created = answer.ok ? createdSampleDto.safeParse(answer.body) : null;
    if (created?.success) {
      // It stays busy until the page opens: a second click would create another sample.
      router.push(pageHref(slug, created.data.page));
      return;
    }
    setState("failed");
  }

  return (
    <section
      aria-labelledby="home-sample"
      className="flex flex-col gap-3 rounded-theme-large border bg-card p-4 text-card-foreground shadow-raised sm:flex-row sm:items-center sm:justify-between sm:gap-6"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h2 id="home-sample" className="text-body font-strong">
          {t("title")}
        </h2>
        <p className="text-body text-muted-foreground">{t("body")}</p>
        {state === "failed" ? (
          <p role="alert" className="text-body text-danger">
            {t("failed")}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        aria-disabled={busy}
        onClick={() => {
          if (!busy) void create();
        }}
        className={`${buttonPrimary} shrink-0`}
      >
        <span aria-live="polite">{t(busy ? "creating" : "action")}</span>
      </button>
    </section>
  );
}

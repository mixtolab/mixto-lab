"use client";

import { Icon } from "@mixto/ui";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { Panel } from "@/components/panel";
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
      // The menu is in the frame, which stays from one screen to the next: without this, the page
      // just made is not in it until everything is loaded again.
      router.refresh();
      return;
    }
    setState("failed");
  }

  return (
    <Panel title={t("title")}>
      <div className="flex flex-col gap-3 px-4 pb-4">
        <p className="text-body text-muted-foreground">{t("body")}</p>
        <button
          type="button"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) void create();
          }}
          className={`${buttonPrimary} w-full`}
        >
          <Icon name="sparkles" />
          <span aria-live="polite">{t(busy ? "creating" : "action")}</span>
        </button>
        {state === "failed" ? (
          <p role="alert" className="text-body text-danger">
            {t("failed")}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}

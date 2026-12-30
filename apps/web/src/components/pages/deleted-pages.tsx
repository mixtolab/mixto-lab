"use client";

/** The deleted pages, to restore them (ADR 0252). A page arrives here on being deleted (ADR 0322). */
import { Button } from "@mixto/ui";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Panel } from "@/components/panel";
import { createPageClient } from "@/lib/page-editor/client";

export function DeletedPages({
  slug,
  pages,
}: {
  slug: string;
  pages: readonly { id: string; name: string }[];
}) {
  const t = useTranslations("pages.list");
  const actions = useTranslations("pages.actions");
  const router = useRouter();
  const client = useMemo(() => createPageClient(slug), [slug]);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<"restoreNeedsData" | "failed" | null>(null);

  async function restore(id: string) {
    setBusy(id);
    setProblem(null);
    const restored = await client.restore(id);
    setBusy(null);
    if (restored.ok) router.refresh();
    else setProblem(restored.code === "forbidden" ? "restoreNeedsData" : "failed");
  }

  return (
    <Panel title={t("deletedTitle")}>
      {problem === null ? null : (
        <p role="alert" className="border-t px-4 py-2.5 text-body text-danger">
          {actions(problem)}
        </p>
      )}
      <ul>
        {pages.map((each) => (
          <li
            key={each.id}
            className="flex items-center justify-between gap-3 border-t px-4 py-2.5"
          >
            <span className="min-w-0 truncate">{each.name}</span>
            <Button
              variant="secondary"
              aria-label={t("restoreName", { name: each.name })}
              loading={busy === each.id}
              onClick={() => restore(each.id)}
            >
              {t("restore")}
            </Button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

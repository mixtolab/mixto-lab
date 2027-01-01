"use client";

/**
 * What would stop working, before publishing a dataset or a model (ADR 0358). It appears only when
 * there is something to say, and publishing is still up to whoever asked for it.
 */
import { Button, Dialog } from "@mixto/ui";
import { Boxes, LayoutDashboard, Table2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useState } from "react";
import type { ApiResult } from "@/lib/dataset-client";
import { datasetPageHref } from "@/lib/dataset-client";
import { workspaceHref } from "@/lib/nav";
import { impactMatters, type PublishImpactDto } from "@/lib/publish-impact";

/** It could not be asked: that is not the same as nothing breaking, and it is said. */
const UNKNOWN: PublishImpactDto = { complete: false, broken: [], readers: [] };

interface Pending {
  readonly impact: PublishImpactDto;
  readonly publish: () => void;
}

/**
 * Asks before publishing. `check` answers whether it can go ahead now; if not, `pending` is left for
 * the dialog, which publishes if the person says so.
 */
export function usePublishImpact() {
  const [pending, setPending] = useState<Pending | null>(null);
  const check = useCallback(
    async (asked: Promise<ApiResult<PublishImpactDto>>, publish: () => void): Promise<boolean> => {
      const response = await asked;
      const impact = response.ok ? response.value : UNKNOWN;
      if (!impactMatters(impact)) return true;
      setPending({ impact, publish });
      return false;
    },
    [],
  );
  const close = useCallback(() => setPending(null), []);
  return { pending, check, close };
}

const KINDS = { page: LayoutDashboard, data_model: Boxes } as const;

export function PublishImpactDialog({
  slug,
  pending,
  onClose,
}: {
  slug: string;
  pending: Pending | null;
  onClose: () => void;
}) {
  const t = useTranslations("publishImpact");
  return (
    <Dialog
      variant="danger"
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(pending && pending.impact.broken.length === 0 ? "titleUnsure" : "title")}
      closeLabel={t("close")}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              pending?.publish();
              onClose();
            }}
          >
            {t("publish")}
          </Button>
        </>
      }
    >
      {pending ? <Impact slug={slug} impact={pending.impact} /> : null}
    </Dialog>
  );
}

/** What there is to say, one line for each thing. */
export function Impact({ slug, impact }: { slug: string; impact: PublishImpactDto }) {
  const t = useTranslations("publishImpact");
  const spanish = useLocale().startsWith("es");
  const seen = impact.broken.filter((one) => one.id !== "");
  const hidden = impact.broken.length - seen.length;
  const hrefOf = (kind: "page" | "data_model", id: string) =>
    workspaceHref(slug, `/${kind === "page" ? "pages" : "models"}/${id}`);
  const link = "font-emphasis underline-offset-4 hover:underline";
  return (
    <div className="flex max-h-[50dvh] flex-col gap-4 overflow-y-auto text-body">
      {seen.map(({ kind, id, name, pieces }) => {
        const Icon = KINDS[kind];
        return (
          <section key={`${kind}:${id}`} aria-label={name} className="flex flex-col gap-1">
            {/* In another tab: what is about to be published stays here. */}
            <h3 className="flex items-center gap-2">
              <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <a href={hrefOf(kind, id)} target="_blank" rel="noreferrer" className={link}>
                {name}
              </a>
            </h3>
            <ul className="flex flex-col pl-6">
              {pieces.map(({ title, type, missing }, index) => (
                <li
                  // Two widgets may have the same title: their place is what tells them apart.
                  // biome-ignore lint/suspicious/noArrayIndexKey: the list is not reordered
                  key={index}
                  className="flex flex-wrap items-baseline justify-between gap-x-4 border-t py-1.5"
                >
                  <span className="min-w-0 break-words">
                    {title ?? (type === null ? "" : spanish ? type.es : type.en)}
                  </span>
                  <span className="min-w-0 break-words text-caption text-muted-foreground">
                    {missing.length === 0
                      ? t("noLongerFits")
                      : t("missing", { names: missing.join(", ") })}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {hidden === 0 ? null : <p>{t("hidden", { count: hidden })}</p>}
      {impact.readers.length === 0 ? null : (
        <section aria-label={t("readers")} className="flex flex-col gap-1">
          <h3 className="text-muted-foreground">{t("readers")}</h3>
          <ul className="flex flex-col gap-1">
            {impact.readers.map(({ id, name }, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: those that cannot be seen have no id
              <li key={`${index}:${id}`} className="flex items-center gap-2">
                <Table2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                {id === "" ? (
                  t("someDataset")
                ) : (
                  <a
                    href={datasetPageHref(slug, id)}
                    target="_blank"
                    rel="noreferrer"
                    className={link}
                  >
                    {name}
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {impact.complete ? null : <p className="text-warning">{t("incomplete")}</p>}
    </div>
  );
}

"use client";

/** The sources, for whoever connects them and does not write queries (ADR 0389). */
import { buttonClass } from "@mixto/ui";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { PageHeader } from "@/components/page-header";
import type { PlaceSource } from "@/lib/data-place/place";
import { workspaceHref } from "@/lib/nav";
import { useAgo } from "./data-block";
import { sourceGlyph } from "./data-sources";

export function SourceList({
  slug,
  sources,
  now: nowText,
  children,
}: {
  slug: string;
  sources: readonly PlaceSource[];
  now: string;
  /** What is above the list, such as the sources whose deletion has not finished. */
  children?: ReactNode;
}) {
  const t = useTranslations("data");
  const now = useMemo(() => new Date(nowText), [nowText]);
  const ago = useAgo(now);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t("title")}
        actions={
          <Link href={workspaceHref(slug, "/connections/new")} className={buttonClass("primary")}>
            <Plus aria-hidden className="size-4" />
            {t("connect")}
          </Link>
        }
      />
      {children}
      {sources.length === 0 ? (
        <p role="status" className="py-16 text-center text-body text-muted-foreground">
          {t("noSources")}
        </p>
      ) : (
        <ul
          aria-label={t("sources")}
          data-enter="panel"
          className="divide-y overflow-hidden rounded-theme-large border bg-card text-card-foreground"
        >
          {sources.map((source) => {
            const Icon = sourceGlyph(source);
            const bad = source.test?.ok === false;
            return (
              <li key={source.id} data-enter="row">
                <Link
                  href={workspaceHref(slug, `/connections/${encodeURIComponent(source.id)}`)}
                  className="flex h-11 items-center gap-3 px-4 text-body motion-colors hover:bg-muted"
                >
                  <Icon
                    aria-hidden
                    className={`size-4 shrink-0 ${bad ? "text-danger" : "text-muted-foreground"}`}
                  />
                  <span className="min-w-0 truncate font-emphasis">{source.name}</span>
                  <span className="min-w-0 flex-1 truncate text-caption text-muted-foreground">
                    {source.installed ? source.kind : t("notInstalled", { kind: source.kind })}
                  </span>
                  <span
                    className={`shrink-0 text-caption ${bad ? "text-danger" : "text-muted-foreground"}`}
                  >
                    {source.test === null
                      ? t("neverTested")
                      : t(bad ? "didNotAnswer" : "answered", { when: ago(source.test.at) })}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

"use client";

/** Las versiones guardadas: cada una se puede abrir en el editor o publicar (ADR 0159). */
import { useTranslations } from "next-intl";
import { buttonSecondary } from "@/components/forms/classes";
import { StatusChip } from "@/components/status-chip";
import { useAppFormat } from "@/lib/use-format";

export interface VersionItem {
  readonly id: string;
  readonly number: number;
  /** ISO 8601: el servidor la entrega como texto. */
  readonly createdAt: string;
  readonly author: string | null;
  readonly published: boolean;
}

export function VersionList({
  versions,
  busy,
  onOpen,
  onPublish,
}: {
  versions: readonly VersionItem[];
  busy: boolean;
  onOpen: (version: VersionItem) => void;
  onPublish: (version: VersionItem) => void;
}) {
  const t = useTranslations("pages.versions");
  // Usa el idioma y la zona horaria del espacio.
  const format = useAppFormat();
  return (
    <ol className="divide-y text-body">
      {versions.map((version) => (
        <li key={version.id} className="flex flex-col gap-2 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-strong">{t("item", { number: version.number })}</span>
            {version.published ? <StatusChip tone="success">{t("published")}</StatusChip> : null}
          </div>
          <span className="text-caption text-muted-foreground">
            {t("by", {
              date: format.dateTime(new Date(version.createdAt), "medium", "short"),
              author: version.author ?? t("unknownAuthor"),
            })}
          </span>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={buttonSecondary}
              aria-label={t("load", { number: version.number })}
              disabled={busy}
              onClick={() => onOpen(version)}
            >
              {t("loadShort")}
            </button>
            {version.published ? null : (
              <button
                type="button"
                className={buttonSecondary}
                aria-label={t("publish", { number: version.number })}
                disabled={busy}
                onClick={() => onPublish(version)}
              >
                {t("publishShort")}
              </button>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

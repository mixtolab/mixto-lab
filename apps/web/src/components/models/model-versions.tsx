"use client";

import { Button, Dialog } from "@mixto/ui";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { StatusChip } from "@/components/status-chip";
import type { ModelVersionDto } from "@/lib/model-client";
import { useAppFormat } from "@/lib/use-format";

/** What was published and saved, which one is in use and going back to a previous one. */
export function ModelVersions({
  versions,
  hasChanges,
  busy,
  onPublish,
  onRestore,
}: {
  versions: readonly ModelVersionDto[];
  /** The draft has changes that going back to another version would erase. */
  hasChanges: boolean;
  busy: boolean;
  onPublish: (version: ModelVersionDto) => void;
  onRestore: (version: ModelVersionDto, force: boolean) => void;
}) {
  const t = useTranslations("models.versions");
  const format = useAppFormat();
  const [replacing, setReplacing] = useState<ModelVersionDto | null>(null);
  if (versions.length === 0) return <p className="p-4 text-muted-foreground">{t("empty")}</p>;
  return (
    <>
      <ul>
        {versions.map((version) => (
          <li key={version.id} className="flex flex-col gap-2 border-b px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="font-emphasis">{t("version", { number: version.number })}</span>
              {version.published ? <StatusChip tone="success">{t("published")}</StatusChip> : null}
              <span className="numeric ml-auto text-caption text-muted-foreground">
                {format.dateTime(new Date(version.createdAt), "medium", "short")}
              </span>
            </div>
            <p className="text-caption text-muted-foreground">
              {version.authorName ?? t("someone")}
            </p>
            <div className="flex flex-wrap gap-2">
              {version.published ? null : (
                <Button variant="secondary" disabled={busy} onClick={() => onPublish(version)}>
                  {t("publish")}
                </Button>
              )}
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => (hasChanges ? setReplacing(version) : onRestore(version, false))}
              >
                {t("restore")}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <Dialog
        variant="danger"
        open={replacing !== null}
        onOpenChange={(open) => {
          if (!open) setReplacing(null);
        }}
        title={t("replaceTitle")}
        description={t("replaceBody")}
        closeLabel={t("close")}
        footer={
          <>
            <Button variant="secondary" onClick={() => setReplacing(null)}>
              {t("cancel")}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (replacing) onRestore(replacing, true);
                setReplacing(null);
              }}
            >
              {t("replace")}
            </Button>
          </>
        }
      />
    </>
  );
}

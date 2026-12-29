"use client";

import { Button, Dialog } from "@mixto/ui";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { StatusChip } from "@/components/status-chip";
import type { ModelVersionDto } from "@/lib/model-client";
import { useAppFormat } from "@/lib/use-format";
import { Empty, Part } from "./shared";

/** «Versiones»: what is saved, which one is in use and going back to a previous one. */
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

  return (
    <Part title={t("title")} intro={t("intro")}>
      {versions.length === 0 ? (
        <Empty>{t("empty")}</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table aria-label={t("table")} className="w-full min-w-max text-body">
            <thead className="text-left text-muted-foreground">
              <tr className="h-10 border-t">
                {(["number", "author", "when"] as const).map((column) => (
                  <th key={column} scope="col" className="px-4 text-caption font-emphasis">
                    {t(column)}
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {versions.map((version) => (
                <tr key={version.id} className="border-t">
                  <td className="numeric px-4 py-2.5">
                    <span className="flex items-center gap-2">
                      {version.number}
                      {version.published ? (
                        <StatusChip tone="success">{t("published")}</StatusChip>
                      ) : null}
                    </span>
                  </td>
                  <td className="px-4 py-2.5">{version.authorName ?? t("someone")}</td>
                  <td className="numeric px-4 py-2.5 text-muted-foreground">
                    {format.dateTime(new Date(version.createdAt), "medium", "short")}
                  </td>
                  <td className="px-4 py-2.5">
                    <span className="flex justify-end gap-2">
                      {version.published ? null : (
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={() => onPublish(version)}
                        >
                          {t("publish")}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        disabled={busy}
                        onClick={() =>
                          hasChanges ? setReplacing(version) : onRestore(version, false)
                        }
                      >
                        {t("restore")}
                      </Button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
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
    </Part>
  );
}

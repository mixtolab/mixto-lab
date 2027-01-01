"use client";

/** How the file of a table is read: what its connector asks, its columns and their types. */
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { FilePreview } from "@/components/files/file-preview";
import { ProblemText } from "@/components/files/problem-text";
import { SidePanel } from "@/components/workbench/side-panel";
import { parseOverview, type TableView } from "@/lib/file-api";
import { type FileProblem, fileProblemOf, sendJson } from "@/lib/file-upload";
import type { BringFiles } from "./use-bring-file";

export function FileReading({
  slug,
  connectionId,
  table,
  files,
  onLoaded,
  onClose,
}: {
  slug: string;
  connectionId: string;
  table: string;
  files: BringFiles;
  onLoaded: (table: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations("bring");
  const base = `/api/w/${encodeURIComponent(slug)}/connections/${encodeURIComponent(connectionId)}/files`;
  const [found, setFound] = useState<TableView | FileProblem | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void sendJson(base, "GET", undefined, controller.signal).then((answer) => {
      if (controller.signal.aborted) return;
      const own = answer.ok
        ? parseOverview(answer.body)?.tables.find((one) => one.table === table)
        : undefined;
      setFound(own ?? (answer.ok ? { key: "notFound", values: {} } : fileProblemOf(answer.body)));
    });
    return () => controller.abort();
  }, [base, table]);
  const upload = found !== null && "upload" in found ? found.upload : null;
  return (
    <SidePanel title={t("howRead")} wide onClose={onClose}>
      {found === null ? (
        <p role="status" className="p-4 text-muted-foreground">
          {t("looking")}
        </p>
      ) : "key" in found ? (
        <div className="p-4">
          <ProblemText problem={found} />
        </div>
      ) : upload?.load ? (
        <FilePreview
          base={base}
          file={{ id: upload.id, fileName: upload.fileName, size: upload.size }}
          fields={files.fields}
          maxRows={files.maxRows}
          maxBytes={files.maxBytes}
          initial={{
            id: found.id,
            table: found.table,
            options: upload.load.options,
            typeOverrides: upload.load.typeOverrides,
          }}
          onLoaded={(done) => onLoaded(done.table)}
          onClose={onClose}
          onDiscard={onClose}
        />
      ) : (
        <p className="p-4 text-muted-foreground">{t("fileGone")}</p>
      )}
    </SidePanel>
  );
}

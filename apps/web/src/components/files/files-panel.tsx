"use client";

import { useTranslations } from "next-intl";
import { type DragEvent, useCallback, useEffect, useRef, useState } from "react";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import type { FormField } from "@/lib/connector-form";
import { type OverviewView, type PendingView, parseOverview, type TableView } from "@/lib/file-api";
import { type FileProblem, fileProblemOf, sendJson, uploadFile } from "@/lib/file-upload";
import { useAppFormat } from "@/lib/use-format";
import { FilePreview, type PreviousLoad, type StoredFile } from "./file-preview";
import { LoadedTables, PendingUploads } from "./loaded-tables";
import { ProblemText } from "./problem-text";
import { ProgressBar } from "./progress-bar";

type Stage =
  | { kind: "idle" }
  | { kind: "uploading"; name: string; sent: number; total: number; finishing: boolean }
  | { kind: "preview"; file: StoredFile; previous?: PreviousLoad };

/**
 * La pantalla de carga de una conexión de archivos: subir (con su avance), ver cómo se leería,
 * corregir las opciones y los tipos, y cargar. Debajo, las tablas que ya quedaron cargadas. Sale
 * del manifiesto del conector: no sabe qué archivos lee.
 */
export function FilesPanel({
  slug,
  connectionId,
  extensions,
  fields,
  initial,
}: {
  slug: string;
  connectionId: string;
  /** Las extensiones que acepta el conector, sin punto. */
  extensions: string[];
  fields: FormField[];
  initial: OverviewView;
}) {
  const t = useTranslations("files");
  const tUpload = useTranslations("files.upload");
  const tLoad = useTranslations("files.load");
  const format = useAppFormat();
  const base = `/api/w/${encodeURIComponent(slug)}/connections/${encodeURIComponent(connectionId)}/files`;
  const tablesBase = `/api/w/${encodeURIComponent(slug)}/connections/${encodeURIComponent(connectionId)}/tables`;

  const [overview, setOverview] = useState<OverviewView>(initial);
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [problem, setProblem] = useState<FileProblem | null>(null);
  const [done, setDone] = useState<{ table: string; rows: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [working, setWorking] = useState(false);
  const input = useRef<HTMLInputElement | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const context = {
    maxRows: overview.limits.maxRows,
    maxBytes: overview.limits.maxUploadBytes,
    formatSize: (bytes: number) => format.bytes(bytes),
  };

  const refresh = useCallback(async () => {
    const result = await sendJson(base, "GET", undefined);
    if (result.ok) {
      const next = parseOverview(result.body);
      if (next) setOverview(next);
    }
  }, [base]);

  const accept = extensions.map((extension) => `.${extension}`).join(",");

  const upload = async (file: File) => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setProblem(null);
    setDone(null);
    setStage({ kind: "uploading", name: file.name, sent: 0, total: file.size, finishing: false });
    const result = await uploadFile({
      base,
      file,
      signal: controller.signal,
      formatSize: context.formatSize,
      onProgress: (sent, total) =>
        setStage({ kind: "uploading", name: file.name, sent, total, finishing: sent >= total }),
    });
    if (abort.current !== controller) return;
    if (result.ok) {
      setStage({
        kind: "preview",
        file: { id: result.upload.id, fileName: result.upload.fileName, size: result.upload.size },
      });
    } else {
      setStage({ kind: "idle" });
      setProblem(result.aborted ? { key: "cancelled", values: {} } : result.problem);
    }
    void refresh();
  };

  const discard = async (id: string) => {
    setWorking(true);
    setProblem(null);
    const result = await sendJson(`${base}/${encodeURIComponent(id)}`, "DELETE", undefined);
    if (!result.ok) setProblem(fileProblemOf(result.body, context));
    setWorking(false);
    setStage({ kind: "idle" });
    await refresh();
  };

  const remove = async (table: TableView) => {
    setWorking(true);
    setProblem(null);
    setDone(null);
    const result = await sendJson(
      `${tablesBase}/${encodeURIComponent(table.id)}`,
      "DELETE",
      undefined,
    );
    if (!result.ok) setProblem(fileProblemOf(result.body, context));
    setWorking(false);
    await refresh();
  };

  const reload = (table: TableView) => {
    if (!table.upload?.load) return;
    setProblem(null);
    setDone(null);
    setStage({
      kind: "preview",
      file: { id: table.upload.id, fileName: table.upload.fileName, size: table.upload.size },
      previous: {
        id: table.id,
        table: table.table,
        options: table.upload.load.options,
        typeOverrides: table.upload.load.typeOverrides,
      },
    });
  };

  const resume = (pending: PendingView) => {
    setProblem(null);
    setDone(null);
    setStage({
      kind: "preview",
      file: { id: pending.id, fileName: pending.fileName, size: pending.size },
    });
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file && stage.kind === "idle") void upload(file);
  };

  const busy = stage.kind !== "idle" || working;

  return (
    <div className="flex min-w-0 flex-col gap-6" data-testid="files-panel">
      <p className="text-body text-muted-foreground">{t("intro")}</p>

      {stage.kind === "preview" ? (
        <FilePreview
          // Otra carga del mismo archivo empieza de cero.
          key={`${stage.file.id}-${stage.previous?.table ?? ""}`}
          base={base}
          file={stage.file}
          fields={fields}
          maxRows={overview.limits.maxRows}
          maxBytes={overview.limits.maxUploadBytes}
          {...(stage.previous ? { initial: stage.previous } : {})}
          onLoaded={(info) => {
            setDone(info);
            setStage({ kind: "idle" });
            void refresh();
          }}
          onClose={() => {
            setStage({ kind: "idle" });
            void refresh();
          }}
          onDiscard={() => void discard(stage.file.id)}
        />
      ) : (
        <section className="flex min-w-0 flex-col gap-3" aria-labelledby="upload-title">
          <h3 id="upload-title" className="text-subtitle font-strong">
            {tUpload("title")}
          </h3>
          {/* biome-ignore lint/a11y/noStaticElementInteractions: arrastrar es un atajo; el botón de elegir archivo hace lo mismo con el teclado. */}
          <div
            data-testid="drop-zone"
            onDragOver={(event) => {
              event.preventDefault();
              if (stage.kind === "idle") setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            className={`flex min-w-0 flex-col items-start gap-3 rounded-theme border border-dashed p-4 ${dragging ? "bg-accent text-accent-foreground" : "bg-surface text-surface-foreground"}`}
          >
            <p className="text-body">{dragging ? tUpload("dropActive") : tUpload("drop")}</p>
            <input
              ref={input}
              type="file"
              accept={accept}
              data-testid="file-input"
              aria-label={tUpload("label")}
              // No se ve: el foco del teclado va al botón de abajo, que hace lo mismo y sí se ve.
              tabIndex={-1}
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void upload(file);
              }}
              className="sr-only"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => input.current?.click()}
              className={buttonPrimary}
            >
              {tUpload("choose")}
            </button>
            <p className="text-caption text-muted-foreground">
              {tUpload("accepted", {
                extensions: extensions.map((extension) => `.${extension}`).join(", "),
                size: format.bytes(overview.limits.maxUploadBytes),
              })}
            </p>
          </div>

          {stage.kind === "uploading" ? (
            <div
              className="flex min-w-0 flex-col gap-2"
              role="status"
              data-testid="upload-progress"
            >
              <p className="break-all text-body">{tUpload("uploading", { name: stage.name })}</p>
              <ProgressBar
                percent={stage.total > 0 ? (stage.sent / stage.total) * 100 : null}
                label={tUpload("uploading", { name: stage.name })}
                testId="upload-progressbar"
              />
              <p className="text-caption text-muted-foreground">
                {stage.finishing
                  ? tUpload("finishing")
                  : tUpload("progress", {
                      done: format.bytes(stage.sent),
                      total: format.bytes(stage.total),
                    })}
              </p>
              <button
                type="button"
                onClick={() => abort.current?.abort()}
                className={`${buttonSecondary} self-start`}
              >
                {tUpload("cancel")}
              </button>
            </div>
          ) : null}
        </section>
      )}

      {problem?.key === "cancelled" ? (
        <p role="status" className="text-body text-muted-foreground">
          {tUpload("cancelled")}
        </p>
      ) : problem ? (
        <ProblemText problem={problem} />
      ) : null}

      {done ? (
        <p role="status" data-testid="load-done" className="text-body font-emphasis text-success">
          {tLoad("done", { rows: done.rows, table: done.table })}
        </p>
      ) : null}

      <PendingUploads
        pending={overview.pending}
        busy={busy}
        onContinue={resume}
        onDiscard={(item) => void discard(item.id)}
      />

      <section className="flex min-w-0 flex-col gap-3" aria-labelledby="tables-title">
        <h3 id="tables-title" className="text-subtitle font-strong">
          {t("tables.title")}
        </h3>
        <LoadedTables
          tables={overview.tables}
          busy={busy}
          onReload={reload}
          onRemove={(table) => void remove(table)}
        />
      </section>
    </div>
  );
}

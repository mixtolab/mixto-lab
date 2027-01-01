"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { buttonDanger, buttonSecondary } from "@/components/state-panel";
import type { PendingView, TableView } from "@/lib/file-api";
import { useAppFormat } from "@/lib/use-format";

const statusClass: Record<TableView["status"], string> = {
  loading: "text-warning",
  ready: "text-success",
  failed: "text-danger",
};

/** The tables loaded from the connection, with what can be done with each one. */
export function LoadedTables({
  tables,
  datasetHref,
  busy,
  onReload,
  onRemove,
}: {
  tables: TableView[];
  /** Where a dataset over that table is made; without it, whoever looks cannot make one. */
  datasetHref?: ((table: string) => string) | undefined;
  busy: boolean;
  onReload: (table: TableView) => void;
  onRemove: (table: TableView) => void;
}) {
  const t = useTranslations("files.tables");
  const tErrors = useTranslations("files.errors.source");
  const format = useAppFormat();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState<string | null>(null);

  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  if (tables.length === 0) {
    return (
      <p role="status" className="text-body text-muted-foreground" data-testid="no-tables">
        {t("empty")}
      </p>
    );
  }
  return (
    <ul
      aria-label={t("listLabel")}
      className="flex min-w-0 flex-col gap-3"
      data-testid="loaded-tables"
    >
      {tables.map((table) => {
        const shown = open.has(table.id);
        const sourceKey = table.error?.errorClass ?? "other";
        const known = ["configuration", "limit_exceeded", "timeout", "unavailable"].includes(
          sourceKey,
        );
        return (
          <li
            key={table.id}
            data-testid={`table-${table.table}`}
            data-status={table.status}
            className="flex min-w-0 flex-col gap-3 rounded-theme border bg-surface p-4 text-surface-foreground"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="break-all font-mono text-body-large font-strong">{table.table}</h4>
              <span className={`text-body font-emphasis ${statusClass[table.status]}`}>
                {t(`status.${table.status}`)}
              </span>
            </div>
            <p className="text-body text-muted-foreground">
              {table.rowCount !== null ? `${t("rows", { count: table.rowCount })} · ` : null}
              {t("columns", { count: table.columns.length })}
              {table.upload
                ? ` · ${t("from", { file: table.upload.fileName })} (${format.bytes(table.upload.size)})`
                : null}
              {table.refreshedAt
                ? ` · ${t("loadedAt", { date: format.dateTime(new Date(table.refreshedAt), "medium", "short") })}`
                : null}
            </p>
            {table.status === "failed" ? (
              <p role="status" className="text-body text-danger">
                {t("failedBody", {
                  text: tErrors(known ? (sourceKey as "configuration") : "other"),
                })}
                {table.refreshedAt ? ` ${t("failedKeep")}` : null}
              </p>
            ) : null}
            {table.status === "ready" ? (
              <>
                <p className="break-all font-mono text-caption text-muted-foreground">
                  {t("queryHint", { table: table.table })}
                </p>
                {datasetHref ? (
                  <Link href={datasetHref(table.table)} className={`self-start ${buttonSecondary}`}>
                    {t("newDataset")}
                  </Link>
                ) : null}
              </>
            ) : null}

            {shown ? (
              <div
                className="w-full overflow-x-auto rounded-theme border"
                data-testid={`columns-${table.table}`}
              >
                <table className="w-full min-w-max text-left text-body">
                  <thead className="bg-muted text-muted-foreground">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-emphasis">
                        {t("columnName")}
                      </th>
                      <th scope="col" className="px-3 py-2 font-emphasis">
                        {t("columnType")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {table.columns.map((column) => (
                      <tr key={column.name} className="border-t">
                        <td className="px-3 py-2 font-mono">{column.name}</td>
                        <td className="px-3 py-2">{column.sourceType}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {confirming === table.id ? (
              <div
                role="alert"
                className="flex flex-col gap-3 rounded-theme border border-danger p-3 text-body"
              >
                <p>{t("removeConfirm", { table: table.table })}</p>
                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    data-testid={`remove-yes-${table.table}`}
                    disabled={busy}
                    onClick={() => {
                      setConfirming(null);
                      onRemove(table);
                    }}
                    className={buttonDanger}
                  >
                    {t("removeYes")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirming(null)}
                    className={buttonSecondary}
                  >
                    {t("removeNo")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-3">
                {table.columns.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => toggle(table.id)}
                    aria-expanded={shown}
                    className={buttonSecondary}
                  >
                    {shown ? t("hideColumns") : t("showColumns")}
                  </button>
                ) : null}
                {table.upload?.load ? (
                  <button
                    type="button"
                    data-testid={`reload-${table.table}`}
                    disabled={busy}
                    onClick={() => onReload(table)}
                    className={buttonSecondary}
                  >
                    {t("reload")}
                  </button>
                ) : null}
                <button
                  type="button"
                  data-testid={`remove-${table.table}`}
                  disabled={busy}
                  onClick={() => setConfirming(table.id)}
                  className={buttonSecondary}
                >
                  {t("remove")}
                </button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The uploaded files not yet loaded: they are continued or discarded. */
export function PendingUploads({
  pending,
  busy,
  onContinue,
  onDiscard,
}: {
  pending: PendingView[];
  busy: boolean;
  onContinue: (upload: PendingView) => void;
  onDiscard: (upload: PendingView) => void;
}) {
  const t = useTranslations("files.pending");
  const format = useAppFormat();
  if (pending.length === 0) return null;
  return (
    <section className="flex min-w-0 flex-col gap-3" data-testid="pending-uploads">
      <h4 className="text-body font-emphasis">{t("title")}</h4>
      <ul className="flex flex-col gap-2">
        {pending.map((upload) => (
          <li
            key={upload.id}
            className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-theme border bg-surface p-3 text-body text-surface-foreground"
          >
            <span className="min-w-0 break-all">
              {upload.fileName} · {format.bytes(upload.size)} ·{" "}
              <span className="text-muted-foreground">{t(upload.status)}</span>
            </span>
            <span className="flex flex-wrap gap-2">
              {upload.status === "stored" ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onContinue(upload)}
                  className={buttonSecondary}
                >
                  {t("continue")}
                </button>
              ) : null}
              <button
                type="button"
                disabled={busy}
                onClick={() => onDiscard(upload)}
                className={buttonSecondary}
              >
                {t("discard")}
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

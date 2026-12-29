"use client";

import { DATASET_MAX_REFERENCES, type DatasetReference } from "@mixto/core";
import { useTranslations } from "next-intl";
import { inputClass } from "@/components/forms/field";
import { buttonSecondary } from "@/components/state-panel";
import type { ChainDatasetDto } from "@/lib/dataset-api";
import { sourceCandidates, tableNameFor } from "@/lib/dataset-chain";

/**
 * Which saved datasets this one reads from, and with which table name each one is written (ADR
 * 0275).
 */
export function SourcesPanel({
  chain,
  datasetId,
  references,
  problems,
  onChange,
}: {
  chain: readonly ChainDatasetDto[];
  datasetId: string;
  references: readonly DatasetReference[];
  problems: readonly { path: string; problem: string }[];
  onChange: (references: DatasetReference[]) => void;
}) {
  const t = useTranslations("datasets.chain.sources");
  const candidates = sourceCandidates(chain, datasetId);
  const byId = new Map(chain.map((item) => [item.datasetId, item]));
  const names = references.map((reference) => reference.name);
  const unused = candidates.find(
    (item) => !references.some((reference) => reference.datasetId === item.datasetId),
  );
  const replace = (at: number, next: DatasetReference) =>
    onChange(references.map((reference, index) => (index === at ? next : reference)));

  return (
    <section className="flex max-w-2xl flex-col gap-4" aria-labelledby="sources-title">
      <div className="flex flex-col gap-1">
        <h3 id="sources-title" className="text-body font-strong">
          {t("title")}
        </h3>
        <p className="text-body text-muted-foreground">{t("intro")}</p>
      </div>
      {references.length === 0 ? (
        <p className="text-body text-muted-foreground">{t("empty")}</p>
      ) : null}
      <ul className="flex flex-col gap-3">
        {references.map((reference, index) => {
          const source = byId.get(reference.datasetId);
          const offered = candidates.some((item) => item.datasetId === reference.datasetId);
          const wrong = problems.some((p) => p.path.startsWith(`references[${index}]`));
          return (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: the name and the dataset are edited; the position does not change.
              key={index}
              className="flex flex-col gap-2 rounded-theme border p-3"
            >
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <label htmlFor={`source-${index}`} className="text-caption font-emphasis">
                    {t("dataset")}
                  </label>
                  <select
                    id={`source-${index}`}
                    value={reference.datasetId}
                    onChange={(e) => replace(index, { ...reference, datasetId: e.target.value })}
                    className={inputClass}
                  >
                    {offered ? null : (
                      <option value={reference.datasetId}>
                        {source?.name ?? t("unavailable")}
                      </option>
                    )}
                    {candidates.map((item) => (
                      <option key={item.datasetId} value={item.datasetId}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <label htmlFor={`table-${index}`} className="text-caption font-emphasis">
                    {t("table")}
                  </label>
                  <input
                    id={`table-${index}`}
                    value={reference.name}
                    aria-invalid={wrong || undefined}
                    onChange={(e) => replace(index, { ...reference, name: e.target.value })}
                    className={inputClass}
                  />
                </div>
                <button
                  type="button"
                  className={buttonSecondary}
                  onClick={() => onChange(references.filter((_, at) => at !== index))}
                >
                  {t("remove")}
                </button>
              </div>
              {wrong ? (
                <p role="alert" className="text-caption text-danger">
                  {t("badName")}
                </p>
              ) : null}
              {!offered ? (
                <p role="note" className="text-caption text-warning">
                  {t("unavailableHint")}
                </p>
              ) : null}
              {source && source.columns.length > 0 ? (
                <p className="break-words text-caption text-muted-foreground">
                  {t("columns", { names: source.columns.map((c) => c.name).join(", ") })}
                </p>
              ) : offered ? (
                <p className="text-caption text-muted-foreground">{t("noColumns")}</p>
              ) : null}
            </li>
          );
        })}
      </ul>
      {candidates.length === 0 ? (
        <p className="text-body text-muted-foreground">{t("noCandidates")}</p>
      ) : null}
      <div>
        <button
          type="button"
          className={buttonSecondary}
          disabled={unused === undefined || references.length >= DATASET_MAX_REFERENCES}
          onClick={() => {
            if (unused === undefined) return;
            const name = tableNameFor(unused.name ?? "", names, t("defaultTable"));
            onChange([...references, { name, datasetId: unused.datasetId }]);
          }}
        >
          {t("add")}
        </button>
      </div>
    </section>
  );
}

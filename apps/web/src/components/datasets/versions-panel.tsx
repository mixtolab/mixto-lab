"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import type { ComparisonDto, VersionSummaryDto } from "@/lib/dataset-api";
import { type ApiFailure, type DatasetClient, errorKey } from "@/lib/dataset-client";
import { useAppFormat } from "@/lib/use-format";
import { ComparisonView } from "./comparison-view";

type Point = "published" | "draft" | `v:${string}`;

export interface VersionsPanelProps {
  client: DatasetClient;
  datasetId: string;
  versions: VersionSummaryDto[];
  publishedId: string | null;
  /** Before comparing with the draft it has to be saved; returns `false` if it could not. */
  saveDraftFirst: () => Promise<boolean>;
  onPublish: (version: VersionSummaryDto) => void;
  onRestore: (version: VersionSummaryDto) => void;
  busy: boolean;
  readOnly: boolean;
}

export function VersionsPanel({
  client,
  datasetId,
  versions,
  publishedId,
  saveDraftFirst,
  onPublish,
  onRestore,
  busy,
  readOnly,
}: VersionsPanelProps) {
  const t = useTranslations("datasets.versions");
  const errors = useTranslations("datasets.errors");
  const format = useAppFormat();
  const [from, setFrom] = useState<Point>(publishedId ? "published" : "draft");
  const [to, setTo] = useState<Point>("draft");
  const [result, setResult] = useState<ComparisonDto | null>(null);
  const [problem, setProblem] = useState<ApiFailure | null>(null);
  const [comparing, setComparing] = useState(false);

  const published = versions.find((v) => v.id === publishedId) ?? null;

  const compare = async (a: Point, b: Point) => {
    setComparing(true);
    setProblem(null);
    setResult(null);
    try {
      if ((a === "draft" || b === "draft") && !(await saveDraftFirst())) return;
      const response = await client.compare(datasetId, a, b);
      if (response.ok) setResult(response.value);
      else setProblem(response);
    } finally {
      setComparing(false);
    }
  };

  const pointLabel = (point: Point): string => {
    if (point === "published") return t("points.published");
    if (point === "draft") return t("points.draft");
    const version = versions.find((v) => v.id === point.slice(2));
    return version ? t("points.version", { number: version.number }) : point;
  };
  const points: Point[] = [
    ...(publishedId ? (["published"] as const) : []),
    "draft",
    ...versions.map((v): Point => `v:${v.id}`),
  ];

  return (
    <div className="flex flex-col gap-6">
      {versions.length === 0 ? (
        <p className="text-body text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul aria-label={t("list")} className="flex flex-col divide-y rounded-theme border">
          {versions.map((version) => {
            const isPublished = version.id === publishedId;
            const isOlder = published !== null && version.number < published.number;
            return (
              <li
                key={version.id}
                className="flex flex-col gap-2 p-3 @lg:flex-row @lg:items-center @lg:justify-between"
              >
                <div className="flex flex-col gap-1">
                  <p className="flex flex-wrap items-center gap-2 text-body font-emphasis">
                    {t("number", { number: version.number })}
                    {isPublished ? (
                      <span className="rounded-theme border border-primary px-2 py-0.5 text-caption font-regular">
                        {t("published")}
                      </span>
                    ) : null}
                  </p>
                  <p className="text-caption text-muted-foreground">
                    {version.author
                      ? t("by", {
                          name: version.author.name,
                          date: format.dateTime(new Date(version.createdAt), "medium", "short"),
                        })
                      : format.dateTime(new Date(version.createdAt), "medium", "short")}
                  </p>
                  {version.note ? <p className="text-body">{version.note}</p> : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={comparing}
                    onClick={() => {
                      setFrom(`v:${version.id}`);
                      setTo("draft");
                      void compare(`v:${version.id}`, "draft");
                    }}
                    className={`${buttonSecondary} h-8 px-3`}
                  >
                    {t("compareWithDraft")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || readOnly}
                    onClick={() => onRestore(version)}
                    className={`${buttonSecondary} h-8 px-3`}
                  >
                    {t("toDraft")}
                  </button>
                  {isPublished ? null : (
                    <button
                      type="button"
                      disabled={busy || readOnly}
                      onClick={() => onPublish(version)}
                      className={`${buttonSecondary} h-8 px-3`}
                    >
                      {isOlder ? t("rollback") : t("publish")}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <section className="flex flex-col gap-3" aria-labelledby="compare-title">
        <h3 id="compare-title" className="text-body font-strong">
          {t("compareTitle")}
        </h3>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void compare(from, to);
          }}
        >
          <div className="flex flex-col gap-1">
            <label
              htmlFor="compare-from"
              className="text-caption font-emphasis text-muted-foreground"
            >
              {t("from")}
            </label>
            <select
              id="compare-from"
              value={from}
              onChange={(e) => setFrom(e.target.value as Point)}
              className={`${inputClass} w-48`}
            >
              {points.map((p) => (
                <option key={p} value={p}>
                  {pointLabel(p)}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label
              htmlFor="compare-to"
              className="text-caption font-emphasis text-muted-foreground"
            >
              {t("to")}
            </label>
            <select
              id="compare-to"
              value={to}
              onChange={(e) => setTo(e.target.value as Point)}
              className={`${inputClass} w-48`}
            >
              {points.map((p) => (
                <option key={p} value={p}>
                  {pointLabel(p)}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" disabled={comparing} className={buttonPrimary}>
            {t("compare")}
          </button>
        </form>
        <p className="text-caption text-muted-foreground">{t("draftNote")}</p>
        {problem ? (
          <p role="alert" className="text-body text-danger">
            {errors(errorKey(problem))}
          </p>
        ) : null}
        {result ? <ComparisonView comparison={result} /> : null}
      </section>
    </div>
  );
}

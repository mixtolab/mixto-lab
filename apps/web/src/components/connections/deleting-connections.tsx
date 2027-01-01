"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Panel } from "@/components/panel";
import { buttonSecondary } from "@/components/state-panel";
import { callApi } from "@/lib/api-client";

export interface DeletingRow {
  id: string;
  name: string;
  /** What the last failed pass could not remove, or empty while none has failed. */
  failure: "tables" | "files" | null;
  /** When the deletion was asked, already written for the reader. */
  since: string;
}

/** The connections whose deletion has not finished, with why and a way to try again. */
export function DeletingConnections({
  slug,
  connections,
}: {
  slug: string;
  connections: DeletingRow[];
}) {
  const t = useTranslations("connections");
  if (connections.length === 0) return null;
  return (
    <Panel title={t("deletion.title")}>
      <p className="border-t px-4 py-3 text-body text-muted-foreground">{t("deletion.note")}</p>
      <ul className="divide-y border-t">
        {connections.map((row) => (
          <Row key={row.id} slug={slug} row={row} />
        ))}
      </ul>
    </Panel>
  );
}

function Row({ slug, row }: { slug: string; row: DeletingRow }) {
  const t = useTranslations("connections");
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<"forbidden" | "inProgress" | "unexpected" | null>(null);

  async function retry() {
    setPending(true);
    setProblem(null);
    const result = await callApi(
      `/api/w/${encodeURIComponent(slug)}/connections/${encodeURIComponent(row.id)}`,
      { method: "DELETE" },
    );
    setPending(false);
    // "Not found" means that another pass finished it: the row goes with the refresh.
    if (!result.ok && result.problem.kind !== "not_found") {
      const kind = result.problem.kind;
      setProblem(
        kind === "forbidden" ? "forbidden" : kind === "in_progress" ? "inProgress" : "unexpected",
      );
    }
    // Also after a failure: what it could not remove may be something else now.
    router.refresh();
  }

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="truncate text-body font-emphasis">{row.name}</span>
        <span className="text-body">
          {row.failure === null
            ? t("deletion.pending")
            : row.failure === "files"
              ? t("deletion.failedFiles")
              : t("deletion.failedTables")}
        </span>
        <span className="text-caption text-muted-foreground">
          {t("deletion.since", { date: row.since })}
        </span>
        {problem ? (
          <span role="alert" className="text-body text-danger">
            {t(`errors.${problem}`)}
          </span>
        ) : null}
      </div>
      <button
        type="button"
        disabled={pending}
        aria-label={t("deletion.retryLabel", { name: row.name })}
        onClick={() => void retry()}
        className={buttonSecondary}
      >
        {pending ? t("deletion.retrying") : t("deletion.retry")}
      </button>
    </li>
  );
}

"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { buttonPrimary } from "@/components/state-panel";
import { bringHref } from "@/lib/bring/client";
import type { FormField } from "@/lib/connector-form";
import { parseResourceOverview, type ResourceOverviewView, type TableView } from "@/lib/file-api";
import { type FileProblem, runLoad, sendJson } from "@/lib/file-upload";
import { RESOURCE_PROBLEMS, resourceProblemOf } from "@/lib/resource-api";
import { type PreviousResource, ResourceForm } from "./resource-form";
import { ResourceProblem } from "./resource-problem";
import { ResourceTables } from "./resource-tables";

type Stage = { kind: "idle" } | { kind: "form"; previous?: PreviousResource };

/**
 * The screen of a connection whose connector loads resources into a table (an API, for example):
 * the tables already loaded, with their button to refresh by hand, and the form to load another. It
 * comes from the connector manifest: it does not know which resources it reads.
 */
export function ResourcesPanel({
  slug,
  connectionId,
  canQuery,
  fields,
  initial,
}: {
  slug: string;
  connectionId: string;
  /** Whoever looks can make datasets. */
  canQuery: boolean;
  fields: FormField[];
  initial: ResourceOverviewView;
}) {
  const t = useTranslations("resources");
  const tLoad = useTranslations("resources.load");
  const tTables = useTranslations("resources.tables");
  const connectionBase = `/api/w/${encodeURIComponent(slug)}/connections/${encodeURIComponent(connectionId)}`;
  const base = `${connectionBase}/resources`;
  const tablesBase = `${connectionBase}/tables`;

  const [overview, setOverview] = useState<ResourceOverviewView>(initial);
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [problem, setProblem] = useState<FileProblem | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [refreshing, setRefreshing] = useState<{ id: string; rows: number } | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const reload = useCallback(async () => {
    const result = await sendJson(base, "GET", undefined);
    if (result.ok) {
      const next = parseResourceOverview(result.body);
      if (next) setOverview(next);
    }
  }, [base]);

  const remove = async (table: TableView) => {
    setWorking(true);
    setProblem(null);
    setDone(null);
    const result = await sendJson(
      `${tablesBase}/${encodeURIComponent(table.id)}`,
      "DELETE",
      undefined,
    );
    if (!result.ok) setProblem(resourceProblemOf(result.body));
    setWorking(false);
    await reload();
  };

  const refresh = async (table: TableView) => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setProblem(null);
    setDone(null);
    setRefreshing({ id: table.id, rows: 0 });
    const result = await runLoad({
      url: `${tablesBase}/${encodeURIComponent(table.id)}/refresh`,
      signal: controller.signal,
      onEvent: (event) => {
        if (event.type === "progress") setRefreshing({ id: table.id, rows: event.rows });
      },
      context: { maxRows: overview.limits.maxRows },
      problems: RESOURCE_PROBLEMS,
    });
    if (abort.current !== controller) return;
    setRefreshing(null);
    if (result.ok) {
      const rows =
        typeof result.table === "object" && result.table !== null
          ? Number((result.table as { rowCount?: unknown }).rowCount ?? 0)
          : 0;
      setDone(tTables("refreshed", { rows, table: table.table }));
    } else if (result.aborted) {
      setDone(tTables("refreshCancelled"));
    } else {
      setProblem(result.problem);
    }
    // Whether it fails or not, the table is read again from the count: what is seen is what there
    // is.
    await reload();
  };

  const change = (table: TableView) => {
    if (table.resource === null) return;
    setProblem(null);
    setDone(null);
    setStage({
      kind: "form",
      previous: {
        id: table.id,
        table: table.table,
        options: table.resource.options,
        typeOverrides: table.resource.typeOverrides,
      },
    });
  };

  const busy = stage.kind !== "idle" || working || refreshing !== null;

  return (
    <div className="flex min-w-0 flex-col gap-6" data-testid="resources-panel">
      <p className="text-body text-muted-foreground">{t("intro")}</p>

      {stage.kind === "form" ? (
        <ResourceForm
          // Another load starts from zero.
          key={stage.previous?.table ?? "new"}
          base={base}
          fields={fields}
          maxRows={overview.limits.maxRows}
          {...(stage.previous ? { initial: stage.previous } : {})}
          onLoaded={(info) => {
            setDone(tLoad("done", { rows: info.rows, table: info.table }));
            setStage({ kind: "idle" });
            void reload();
          }}
          onClose={() => {
            setStage({ kind: "idle" });
            void reload();
          }}
        />
      ) : (
        <div>
          <button
            type="button"
            data-testid="open-form"
            disabled={busy}
            onClick={() => {
              setProblem(null);
              setDone(null);
              setStage({ kind: "form" });
            }}
            className={buttonPrimary}
          >
            {t("open")}
          </button>
        </div>
      )}

      {problem ? <ResourceProblem problem={problem} /> : null}
      {done ? (
        <p
          role="status"
          data-testid="resource-done"
          className="text-body font-emphasis text-success"
        >
          {done}
        </p>
      ) : null}

      <section className="flex min-w-0 flex-col gap-3" aria-labelledby="resource-tables-title">
        <h3 id="resource-tables-title" className="text-subtitle font-strong">
          {tTables("title")}
        </h3>
        <ResourceTables
          tables={overview.tables}
          datasetHref={
            canQuery ? (table) => bringHref(slug, { connectionId, path: [table] }) : undefined
          }
          busy={busy}
          refreshing={refreshing}
          onRefresh={(table) => void refresh(table)}
          onCancelRefresh={() => abort.current?.abort()}
          onChange={change}
          onRemove={(table) => void remove(table)}
        />
      </section>
    </div>
  );
}

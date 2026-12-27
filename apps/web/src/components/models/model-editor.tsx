"use client";

import type { DataModel } from "@mixto/core/data-model";
import { Button, Notice, Tabs } from "@mixto/ui";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { StatusChip } from "@/components/status-chip";
import { leavesPage } from "@/lib/leave-guard";
import {
  createModelClient,
  type ModelDraftDto,
  type ModelDto,
  type ModelProblem,
  type ModelVersionDto,
} from "@/lib/model-client";
import { problemPlace } from "@/lib/model-editor/document";
import type { ModelDataset } from "@/lib/model-editor/types";
import { workspaceHref } from "@/lib/nav";
import { CalendarPanel } from "./calendar-panel";
import { CutsPanel } from "./cuts-panel";
import { MeasuresPanel } from "./measures-panel";
import { ModelVersions } from "./model-versions";
import { RelationsPanel } from "./relations-panel";
import { TablesPanel } from "./tables-panel";

export interface ModelEditorData {
  model: ModelDto;
  draft: ModelDraftDto;
  versions: ModelVersionDto[];
  datasets: ModelDataset[];
}

type Message =
  | { tone: "success"; key: "draftSaved" }
  | { tone: "success"; key: "publishedNow" | "unchanged" | "restored"; number: number }
  | { tone: "danger"; code: string; reason: string | null };

export function ModelEditor({
  slug,
  initial,
  workspace,
}: {
  slug: string;
  initial: ModelEditorData;
  workspace: { timezone: string; weekStart: number; currency?: string | undefined };
}) {
  const t = useTranslations("models.editor");
  const errors = useTranslations("models.errors");
  const client = useMemo(() => createModelClient(slug), [slug]);
  const modelId = initial.model.id;

  // Van juntos: lo que se ve y la última foto que el servidor tiene.
  const [{ model, saved }, setDocument] = useState(() => ({
    model: initial.draft.document,
    saved: JSON.stringify(initial.draft.document),
  }));
  const setModel = useCallback(
    (next: DataModel) => setDocument((current) => ({ ...current, model: next })),
    [],
  );
  /** Por qué el servidor no aceptó lo último que se le mandó. */
  const [rejected, setRejected] = useState<ModelProblem[] | null>(null);
  const [draft, setDraft] = useState(initial.draft);
  const [info, setInfo] = useState(initial.model);
  const [versions, setVersions] = useState(initial.versions);
  const [tab, setTab] = useState("data");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  /** Hay una acción en curso: otra no parte hasta que termine. */
  const working = useRef(false);

  const dirty = JSON.stringify(model) !== saved;
  useLeaveGuard(dirty, t("leave"));

  const guarded = async (work: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setMessage(null);
    try {
      await work();
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const fail = (failure: {
    code: string;
    reason: string | null;
    problems?: ModelProblem[] | undefined;
  }) => {
    setRejected(failure.problems ?? null);
    setMessage({ tone: "danger", code: failure.code, reason: failure.reason });
  };

  /**
   * Toma lo que devolvió el servidor. Si la persona siguió cambiando mientras tanto (ya no es lo que
   * se envió), lo suyo se queda y aparece como cambio sin guardar.
   */
  const adopt = useCallback((next: ModelDraftDto, sent: DataModel) => {
    setDraft(next);
    setRejected(null);
    setDocument((current) => ({
      model: current.model === sent ? next.document : current.model,
      saved: JSON.stringify(next.document),
    }));
  }, []);

  /** Guarda si cambió y devuelve la revisión; `null` si no se pudo (y la pantalla dice por qué). */
  const writeDraft = async (): Promise<number | null> => {
    if (!dirty) return draft.revision;
    const response = await client.saveDraft(modelId, {
      document: model,
      expectedRevision: draft.revision,
    });
    if (!response.ok) {
      fail(response);
      return null;
    }
    adopt(response.value, model);
    return response.value.revision;
  };

  const refresh = async () => {
    const [nextInfo, nextVersions] = await Promise.all([
      client.load(modelId),
      client.versions(modelId),
    ]);
    if (nextInfo.ok) setInfo(nextInfo.value);
    if (nextVersions.ok) setVersions(nextVersions.value);
  };

  const onSaveDraft = () =>
    guarded(async () => {
      if ((await writeDraft()) !== null) setMessage({ tone: "success", key: "draftSaved" });
    });

  const onPublishDraft = () =>
    guarded(async () => {
      const revision = await writeDraft();
      if (revision === null) return;
      const response = await client.saveVersion(modelId, {
        note: null,
        publish: true,
        expectedRevision: revision,
      });
      if (!response.ok) return fail(response);
      await refresh();
      setDraft((current) => ({
        ...current,
        baseVersionId: response.value.version.id,
        dirty: false,
      }));
      setMessage({
        tone: "success",
        key: response.value.created ? "publishedNow" : "unchanged",
        number: response.value.version.number,
      });
    });

  const onPublishVersion = (version: ModelVersionDto) =>
    guarded(async () => {
      const response = await client.publish(modelId, version.id);
      if (!response.ok) return fail(response);
      await refresh();
      setMessage({ tone: "success", key: "publishedNow", number: version.number });
    });

  const onRestore = (version: ModelVersionDto, force: boolean) =>
    guarded(async () => {
      const response = await client.restore(modelId, version.id, force);
      if (!response.ok) return fail(response);
      adopt(response.value, model);
      setMessage({ tone: "success", key: "restored", number: version.number });
    });

  const part = { model, datasets: initial.datasets, onChange: setModel };
  const published = info.published;

  return (
    <div className="flex flex-col gap-4">
      <Link
        href={workspaceHref(slug, "/models")}
        className="text-caption text-muted-foreground hover:underline"
      >
        {t("back")}
      </Link>
      <PageHeader
        title={info.name}
        subtitle={info.description}
        actions={
          <>
            {dirty ? <StatusChip tone="warning">{t("unsaved")}</StatusChip> : null}
            <StatusChip tone={published ? "success" : "neutral"}>
              {published ? t("published", { number: published.number }) : t("unpublished")}
            </StatusChip>
            <Button variant="secondary" disabled={busy || !dirty} onClick={onSaveDraft}>
              {t("saveDraft")}
            </Button>
            <Button
              loading={busy}
              disabled={Object.keys(model.measures).length === 0}
              onClick={onPublishDraft}
            >
              {t("publish")}
            </Button>
          </>
        }
      />

      {message ? (
        <Notice
          tone={message.tone}
          toneLabel={message.tone === "success" ? t("ok") : t("error")}
          title={
            message.tone === "danger"
              ? errorText(errors, message)
              : message.key === "draftSaved"
                ? t(message.key)
                : t(message.key, { number: message.number })
          }
          dismissLabel={t("dismiss")}
          onDismiss={() => setMessage(null)}
          action={
            message.tone === "danger" && message.reason === "stale_draft" ? (
              <Button variant="secondary" onClick={() => window.location.reload()}>
                {t("reload")}
              </Button>
            ) : undefined
          }
        />
      ) : null}

      <Problems model={model} problems={rejected ?? draft.problems} />

      <Tabs
        label={t("tabs")}
        value={tab}
        onValueChange={setTab}
        items={[
          { id: "data", label: t("tabData"), content: <TablesPanel slug={slug} {...part} /> },
          { id: "relations", label: t("tabRelations"), content: <RelationsPanel {...part} /> },
          { id: "cuts", label: t("tabCuts"), content: <CutsPanel {...part} /> },
          {
            id: "measures",
            label: t("tabMeasures"),
            content: <MeasuresPanel {...part} currency={workspace.currency} />,
          },
          {
            id: "calendar",
            label: t("tabCalendar"),
            content: <CalendarPanel {...part} workspace={workspace} />,
          },
          {
            id: "versions",
            label: t("tabVersions"),
            content: (
              <ModelVersions
                versions={versions}
                hasChanges={dirty || draft.dirty}
                busy={busy}
                onPublish={onPublishVersion}
                onRestore={onRestore}
              />
            ),
          },
        ]}
      />
    </div>
  );
}

function errorText(
  errors: ReturnType<typeof useTranslations<"models.errors">>,
  failure: { code: string; reason: string | null },
): string {
  for (const key of [failure.reason, failure.code]) {
    if (key && errors.has(key as "unexpected")) return errors(key as "unexpected");
  }
  return errors("unexpected");
}

/** Lo que falta arreglar para publicar, dicho con los nombres que puso la persona. */
function Problems({ model, problems }: { model: DataModel; problems: ModelDraftDto["problems"] }) {
  const t = useTranslations("models.problemsBox");
  const reasons = useTranslations("models.problem");
  if (problems.length === 0) return null;

  const titled = (section: string, name: string): string => {
    const maps: Record<string, Record<string, { label?: string | undefined }>> = {
      tables: model.tables,
      relations: model.relations,
      dimensions: model.dimensions,
      hierarchies: model.hierarchies,
      measures: model.measures,
    };
    return maps[section]?.[name]?.label ?? name;
  };
  const places = {
    tables: "table",
    relations: "relation",
    dimensions: "dimension",
    measures: "measure",
    hierarchies: "hierarchy",
    time: "calendar",
    rates: "rates",
    openTables: "openTables",
    document: "document",
  } as const;

  const line = (problem: ModelDraftDto["problems"][number]): string => {
    const reason = problem.reason as "invalid";
    const text = reasons.has(reason) ? reasons(reason) : reasons("invalid");
    const detail = problem.params.column ?? problem.params.name;
    const message = typeof detail === "string" ? t("detail", { message: text, detail }) : text;
    const { section, name } = problemPlace(problem.path);
    if (name !== null) return t(places[section], { name: titled(section, name), message });
    if (section === "time") return t("calendar", { message });
    if (section === "rates") return t("rates", { message });
    return message;
  };

  return (
    <Panel title={t("title", { count: problems.length })}>
      <ul>
        {problems.map((problem) => (
          <li key={`${problem.path} ${problem.reason}`} className="border-t px-4 py-2">
            {line(problem)}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/**
 * Con cambios sin guardar, salir pide confirmar: el navegador avisa al cerrar o recargar, y un
 * enlace de la propia app pregunta antes de cambiar de pantalla.
 */
function useLeaveGuard(dirty: boolean, question: string): void {
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    const ask = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const link = {
        href: anchor.href,
        target: anchor.target,
        download: anchor.hasAttribute("download"),
      };
      if (!leavesPage(event, link, window.location.href)) return;
      if (window.confirm(question)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", ask, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", ask, true);
    };
  }, [dirty, question]);
}

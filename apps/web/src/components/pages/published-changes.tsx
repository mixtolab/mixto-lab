"use client";

/** What publishing would change of the page people see now (ADR 0353). */
import { validatePage } from "@mixto/core";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import { Panel } from "@/components/panel";
import {
  type NamedChangeLine,
  noChanges,
  type PageChanges,
  pageChanges,
} from "@/lib/page-editor/changes";
import type { PageClient } from "@/lib/page-editor/client";
import { pageOf, type Written } from "@/lib/page-editor/history";
import type { EditorDataset, EditorModel, EditorWidgetType } from "@/lib/page-editor/model";
import { useAppFormat } from "@/lib/use-format";
import { useControlName } from "./filters-panel";

type Published =
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "ready"; readonly document: unknown };

interface Names {
  readonly widgets: readonly EditorWidgetType[];
  readonly datasets: readonly EditorDataset[];
  readonly models: readonly EditorModel[];
}

/** The panel of what differs from the published version. */
export function PublishedChanges(props: Compared) {
  const t = useTranslations("pages.changes");
  const [attempt, setAttempt] = useState(0);
  return (
    <Panel title={t("title", { number: props.version.number })}>
      <div className="max-h-[50dvh] overflow-y-auto border-t px-4 py-3 text-body">
        {/* Another version, or another try, starts over. */}
        <Comparison
          key={`${props.version.id}:${attempt}`}
          {...props}
          onRetry={() => setAttempt((n) => n + 1)}
        />
      </div>
    </Panel>
  );
}

type Compared = {
  client: PageClient;
  pageId: string;
  version: { readonly id: string; readonly number: number };
  written: Written;
  unsaved: boolean;
} & Names;

/** It asks for the published version, which does not change, only once. */
function Comparison({
  client,
  pageId,
  version,
  written,
  unsaved,
  onRetry,
  ...names
}: Compared & { onRetry: () => void }) {
  const t = useTranslations("pages.changes");
  const [published, setPublished] = useState<Published>({ kind: "loading" });
  useEffect(() => {
    let left = false;
    void client.version(pageId, version.id).then((response) => {
      if (left) return;
      setPublished(
        response.ok ? { kind: "ready", document: response.value.document } : { kind: "failed" },
      );
    });
    return () => {
      left = true;
    };
  }, [client, pageId, version.id]);

  const before = useMemo(() => {
    if (published.kind !== "ready") return null;
    const checked = validatePage(published.document);
    return checked.ok ? checked.page : null;
  }, [published]);

  if (published.kind === "loading") return <p role="status">{t("loading")}</p>;
  if (before === null) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2">
        <span>{t("failed")}</span>
        <button type="button" className={buttonSecondary} onClick={onRetry}>
          {t("retry")}
        </button>
      </div>
    );
  }
  return <ChangeList before={before} written={written} unsaved={unsaved} {...names} />;
}

function ChangeList({
  before,
  written,
  unsaved,
  ...names
}: {
  before: NonNullable<ReturnType<typeof pageOf>>;
  written: Written;
  unsaved: boolean;
} & Names) {
  const t = useTranslations("pages.changes");
  const next = pageOf(written);
  if (next === null) return <p role="status">{t("invalid")}</p>;
  const changes = pageChanges(before, next);
  if (noChanges(changes)) return <p role="status">{t("none")}</p>;
  return (
    <div className="flex flex-col gap-2">
      {unsaved ? <p className="text-caption text-muted-foreground">{t("unsaved")}</p> : null}
      <ChangeLines changes={changes} {...names} />
    </div>
  );
}

export function ChangeLines({
  changes,
  widgets,
  datasets,
  models,
}: { changes: PageChanges } & Names) {
  const t = useTranslations("pages.changes");
  const nameOf = useControlName(widgets);
  const format = useAppFormat();
  const named = changes.widgets.map((widget) => nameOf(widget));
  /** Two widgets may be called the same: then each one says which it is. */
  const repeated = new Set(named.filter((name, at) => named.indexOf(name) !== at));
  const refName = (kind: NamedChangeLine["kind"], name: string, ref: string | null) => {
    if (kind === "variable" || kind === "measure") return ref ?? name;
    const found = (kind === "dataset" ? datasets : models).find((one) => one.id === ref);
    return found?.name ?? name;
  };
  return (
    <ul className="flex flex-col gap-1">
      {changes.page.length === 0 ? null : (
        <li>
          {t("page", { parts: format.list(changes.page.map((part) => t(`pageParts.${part}`))) })}
        </li>
      )}
      {changes.widgets.map((widget, at) => {
        const name = named[at] ?? widget.id;
        return (
          <li key={widget.id}>
            {t(`widget.${widget.change}`, {
              name: repeated.has(name) ? `${name} (${widget.id})` : name,
              parts: format.list(widget.parts.map((part) => t(`parts.${part}`))),
            })}
          </li>
        );
      })}
      {changes.named.map(({ kind, name, ref, change }) => (
        <li key={`${kind}:${name}`}>
          {t(`${kind}.${change}`, { name: refName(kind, name, ref) })}
        </li>
      ))}
      {changes.reordered ? <li>{t("reordered")}</li> : null}
    </ul>
  );
}

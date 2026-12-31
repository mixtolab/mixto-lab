"use client";

/**
 * What each filter of the page filters (ADR 0325): whoever builds sees it and changes it. It only
 * changes the document; saving is the editor's.
 */
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { inputClass } from "@/components/forms/classes";
import { Panel } from "@/components/panel";
import { isRecord } from "@/lib/page-editor/document";
import {
  connect,
  type FilterCatalog,
  type FilterControl,
  type FilterTarget,
  filterControls,
  filtersColumn,
  filterTargets,
  rebind,
} from "@/lib/page-editor/filters";
import type {
  DocumentObject,
  EditorDataset,
  EditorModel,
  EditorWidgetType,
} from "@/lib/page-editor/model";

/** How a widget of the page is named: its title and, if it has none, that of its type. */
export function useControlName(types: readonly EditorWidgetType[]) {
  const locale = useLocale();
  return (widget: { readonly title: string | null; readonly widgetType: string }) => {
    const name = types.find((t) => t.type === widget.widgetType)?.name;
    return widget.title ?? (locale.startsWith("es") ? name?.es : name?.en) ?? widget.widgetType;
  };
}

export function FiltersPanel({
  document,
  widgets,
  datasets,
  models,
  disabled,
  onApply,
}: {
  document: DocumentObject | null;
  widgets: readonly EditorWidgetType[];
  datasets: readonly EditorDataset[];
  models: readonly EditorModel[];
  disabled: boolean;
  onApply: (next: DocumentObject) => void;
}) {
  const t = useTranslations("pages.filters");
  const [rejected, setRejected] = useState(false);
  const controls = document === null ? [] : filterControls(document);
  if (document === null || controls.length === 0) return null;
  const catalog: FilterCatalog = { datasets, models };
  const apply = (next: DocumentObject | null) => {
    setRejected(next === null);
    if (next !== null) onApply(next);
  };
  return (
    <Panel title={t("title")}>
      {rejected ? (
        <p role="alert" className="border-t px-4 py-2 text-caption text-danger">
          {t("rejected")}
        </p>
      ) : null}
      {controls.map((control) => (
        <Control
          key={control.id}
          document={document}
          control={control}
          widgets={widgets}
          catalog={catalog}
          disabled={disabled}
          onApply={apply}
        />
      ))}
    </Panel>
  );
}

function Control({
  document,
  control,
  widgets,
  catalog,
  disabled,
  onApply,
}: {
  document: DocumentObject;
  control: FilterControl;
  widgets: readonly EditorWidgetType[];
  catalog: FilterCatalog;
  disabled: boolean;
  onApply: (next: DocumentObject | null) => void;
}) {
  const t = useTranslations("pages.filters");
  const name = useControlName(widgets);
  const targets = filterTargets(document, control, catalog);
  const on = targets.filter((target) => target.on).length;
  return (
    <details className="border-t">
      <summary className="cursor-pointer px-4 py-2.5">
        <span className="font-emphasis">{name(control)}</span>{" "}
        <span className="text-caption text-muted-foreground">
          {on === 0 ? t("nothing") : t("filters", { count: on, total: targets.length })}
        </span>
      </summary>
      <div className="flex flex-col gap-3 px-4 pb-3 text-body">
        {control.kind === "column" ? (
          <Binding
            document={document}
            control={control}
            catalog={catalog}
            disabled={disabled}
            onApply={onApply}
          />
        ) : null}
        {control.kind === "other" ? (
          <p className="text-muted-foreground">{t("cannot")}</p>
        ) : targets.length === 0 ? (
          <p className="text-muted-foreground">{t("noTargets")}</p>
        ) : (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 font-strong">{t("which")}</legend>
            {targets.map((target) => (
              <Target
                key={target.id}
                target={target}
                name={name(target)}
                comparison={control.kind === "comparison"}
                disabled={disabled}
                onChange={(checked, column) =>
                  onApply(connect(document, control.id, target.id, checked, catalog, column))
                }
              />
            ))}
          </fieldset>
        )}
      </div>
    </details>
  );
}

/** Which column of which dataset the control filters. */
function Binding({
  document,
  control,
  catalog,
  disabled,
  onApply,
}: {
  document: DocumentObject;
  control: FilterControl;
  catalog: FilterCatalog;
  disabled: boolean;
  onApply: (next: DocumentObject | null) => void;
}) {
  const t = useTranslations("pages.filters");
  const variables = isRecord(document.variables) ? document.variables : {};
  const variable = variables[control.variable];
  const usable = (dataset: EditorDataset) =>
    dataset.columns.filter((c) => isRecord(variable) && filtersColumn(variable, c.type));
  const datasets = catalog.datasets.filter((d) => usable(d).length > 0);
  const declared = isRecord(document.datasets) ? document.datasets : {};
  const bound = control.binding === null ? undefined : declared[control.binding.dataset];
  const saved = isRecord(bound) ? String(bound.id).toLowerCase() : "";
  const [chosen, setChosen] = useState<string | null>(null);
  const datasetId = chosen ?? saved;
  const dataset = datasets.find((d) => d.id === datasetId);
  const column = datasetId === saved ? (control.binding?.column ?? "") : "";
  if (datasets.length === 0) return null;
  return (
    <>
      <label className="flex flex-col gap-1">
        <span className="font-strong">{t("dataset")}</span>
        <select
          className={inputClass}
          value={dataset?.id ?? ""}
          disabled={disabled}
          onChange={(event) => setChosen(event.target.value)}
        >
          <option value="">{t("choose")}</option>
          {datasets.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </label>
      {dataset === undefined ? null : (
        <label className="flex flex-col gap-1">
          <span className="font-strong">{t("column")}</span>
          <select
            className={inputClass}
            value={column}
            disabled={disabled}
            onChange={(event) => {
              if (event.target.value === "") return;
              onApply(rebind(document, control.id, dataset.id, event.target.value, catalog));
              setChosen(null);
            }}
          >
            <option value="">{t("choose")}</option>
            {usable(dataset).map((c) => (
              <option key={c.name} value={c.name}>
                {c.label ?? c.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}

function Target({
  target,
  name,
  comparison,
  disabled,
  onChange,
}: {
  target: FilterTarget;
  name: string;
  comparison: boolean;
  disabled: boolean;
  onChange: (checked: boolean, column?: string) => void;
}) {
  const t = useTranslations("pages.filters");
  const [picked, setPicked] = useState<string | null>(null);
  const column = picked ?? target.column ?? "";
  // A parameter or a comparison is ticked as it is: there is no column to choose.
  const columns = !comparison && target.param === null;
  const impossible = columns && !target.locked && target.choices.length === 0;
  // Only what is not the same data asks which column: the rest is known.
  const asks = columns && !target.locked && !target.match && target.choices.length > 0;
  const hint = target.locked
    ? t("locked")
    : target.param !== null
      ? t("parameter", { name: target.param })
      : impossible && !target.on
        ? t("noColumn")
        : null;
  return (
    <div className="flex flex-col gap-1">
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className="size-5 shrink-0"
          checked={target.on}
          disabled={disabled || target.locked || (!target.on && columns && column === "")}
          onChange={(event) => onChange(event.target.checked, column === "" ? undefined : column)}
        />
        <span className="min-w-0 break-words">{name}</span>
      </label>
      {hint === null ? null : (
        <span className="pl-7 text-caption text-muted-foreground">{hint}</span>
      )}
      {asks ? (
        <select
          className={`${inputClass} ml-7`}
          aria-label={t("targetColumn", { name })}
          value={column}
          disabled={disabled}
          onChange={(event) => {
            setPicked(event.target.value);
            if (target.on && event.target.value !== "") onChange(true, event.target.value);
          }}
        >
          <option value="">{t("choose")}</option>
          {target.choices.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      ) : null}
    </div>
  );
}

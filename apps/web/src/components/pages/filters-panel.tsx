"use client";

/**
 * What a filter of the page filters (ADR 0325) and what it starts with (ADR 0434): whoever builds sees it
 * and changes it in its panel. It only changes the document; saving is the editor's.
 */
import type { PageVariableValue } from "@mixto/core";
import type { WidgetFormat } from "@mixto/widgets";
import { sameValue } from "@mixto/widgets-kit/control";
import { valueText } from "@mixto/widgets-kit/control-text";
import { writers } from "@mixto/widgets-kit/numbers";
import { useLocale, useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { buttonSecondary, inputClass } from "@/components/forms/classes";
import { isRecord } from "@/lib/page-editor/document";
import {
  connect,
  type FilterCatalog,
  type FilterControl,
  type FilterTarget,
  filtersColumn,
  filterTargets,
  rebind,
  startWith,
} from "@/lib/page-editor/filters";
import type {
  DocumentObject,
  EditorDataset,
  EditorModel,
  EditorWidgetType,
} from "@/lib/page-editor/model";
import type { ViewVariable } from "@/lib/viewer/model";

/** How a widget of the page is named: its title and, if it has none, that of its type. */
export function useControlName(types: readonly EditorWidgetType[]) {
  const locale = useLocale();
  return (widget: { readonly title: string | null; readonly widgetType: string }) => {
    const name = types.find((t) => t.type === widget.widgetType)?.name;
    return widget.title ?? (locale.startsWith("es") ? name?.es : name?.en) ?? widget.widgetType;
  };
}

interface ControlProps {
  readonly document: DocumentObject;
  readonly control: FilterControl;
  readonly onApply: (next: DocumentObject) => void;
}

/** Which widgets a control filters, and by which column: in its panel, beside what else it is. */
export function ControlFilters({
  document,
  control,
  widgets,
  datasets,
  models,
  onApply,
}: ControlProps & {
  readonly widgets: readonly EditorWidgetType[];
  readonly datasets: readonly EditorDataset[];
  readonly models: readonly EditorModel[];
}) {
  const t = useTranslations("pages.filters");
  const name = useControlName(widgets);
  const [rejected, setRejected] = useState(false);
  const catalog: FilterCatalog = { datasets, models };
  const targets = filterTargets(document, control, catalog);
  const on = targets.filter((target) => target.on).length;
  const apply = (next: DocumentObject | null) => {
    setRejected(next === null);
    if (next !== null) onApply(next);
  };
  return (
    <>
      {rejected ? (
        <p role="alert" className="text-caption text-danger">
          {t("rejected")}
        </p>
      ) : null}
      {control.kind === "column" ? (
        <Binding document={document} control={control} catalog={catalog} onApply={apply} />
      ) : null}
      {control.kind === "other" ? (
        <p className="text-muted-foreground">{t("cannot")}</p>
      ) : targets.length === 0 ? (
        <p className="text-muted-foreground">{t("noTargets")}</p>
      ) : (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-muted-foreground">
            {on === 0 ? t("nothing") : t("filters", { count: on, total: targets.length })}
          </legend>
          {targets.map((target) => (
            <Target
              key={target.id}
              target={target}
              name={name(target)}
              comparison={control.kind === "comparison"}
              onChange={(checked, column) =>
                apply(connect(document, control.id, target.id, checked, catalog, column))
              }
            />
          ))}
        </fieldset>
      )}
    </>
  );
}

/**
 * What a control starts with (ADR 0434). It is chosen in the control itself, on the page: whatever it
 * writes, a date, a name or a comparison, is chosen here as whoever reads the page will.
 */
export function ControlStart({
  document,
  control,
  chosen,
  format,
  onApply,
}: ControlProps & {
  /** What is chosen on the page that is being seen; `undefined` while it is not drawn. */
  readonly chosen: ViewVariable | undefined;
  readonly format: WidgetFormat;
}) {
  const t = useTranslations("pages.filters.start");
  const words = useTranslations("widgets.controls");
  const write = useMemo(() => writers(format), [format]);
  if (chosen === undefined) return <p className="text-muted-foreground">{t("notDrawn")}</p>;
  const said = (value: PageVariableValue) =>
    valueText({ ...chosen, value, isDefault: false }, words, write.of, write.list);
  const start = (value: PageVariableValue) => {
    const next = startWith(document, control.variable, value);
    if (next !== null) onApply(next);
  };
  const same = sameValue(chosen.value, chosen.default);
  return (
    <>
      <p>{said(chosen.default)}</p>
      {same ? (
        <p className="text-caption text-muted-foreground">{t("hint")}</p>
      ) : (
        <button
          type="button"
          className={`self-start ${buttonSecondary}`}
          onClick={() => start(chosen.value)}
        >
          {t("withThis", { value: said(chosen.value) })}
        </button>
      )}
      {chosen.default === null || (!same && chosen.value === null) ? null : (
        <button
          type="button"
          className="self-start font-emphasis text-primary underline-offset-4 hover:underline"
          onClick={() => start(null)}
        >
          {t("withNothing")}
        </button>
      )}
    </>
  );
}

/** Which column of which dataset the control filters. */
function Binding({
  document,
  control,
  catalog,
  onApply,
}: {
  document: DocumentObject;
  control: FilterControl;
  catalog: FilterCatalog;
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
        <span className="text-caption text-muted-foreground">{t("dataset")}</span>
        <select
          className={inputClass}
          value={dataset?.id ?? ""}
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
          <span className="text-caption text-muted-foreground">{t("column")}</span>
          <select
            className={inputClass}
            value={column}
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

/** One that can be filtered, and by which of its columns if its data is not the same. */
export function Target({
  target,
  name,
  comparison,
  onChange,
}: {
  target: FilterTarget;
  name: string;
  comparison: boolean;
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
          disabled={target.locked || (!target.on && columns && column === "")}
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

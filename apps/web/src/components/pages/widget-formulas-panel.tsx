"use client";

import { PAGE_NAME_PATTERN } from "@mixto/core";
import { parseFormula, printFormula } from "@mixto/core/formula";
import { Button, Select, TextField } from "@mixto/ui";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { FormulaEditor } from "@/components/formula-editor/formula-editor";
import type { FormulaCheck, FormulaTextProblem } from "@/lib/formula-editor/assist";
import type { DocumentObject, EditorDataset, EditorModel } from "@/lib/page-editor/model";
import {
  datasetOfWidget,
  formulaWidgets,
  measuresForField,
  namesCheck,
  namesForField,
  type OpenedField,
  placeOf,
  reviewOfField,
  withFormula,
} from "@/lib/page-editor/widget-formulas";
import { DataLink, NoData } from "./data-links";

/** The comparing ones hold only if the widget is compared with another period (ADR 0283). */
const COMPARING = ["compared", "change"] as const;

type Problems = readonly {
  readonly path: string;
  readonly reason: string;
  readonly params: Readonly<Record<string, unknown>>;
}[];

/** The models some widget of the page asks, among those whoever edits can use. */
function modelsInUse(document: DocumentObject, models: readonly EditorModel[]): EditorModel[] {
  const declared = document.models;
  if (typeof declared !== "object" || declared === null) return [];
  const ids = Object.values(declared).map((one: { id?: unknown } | null) =>
    String(one?.id).toLowerCase(),
  );
  return models.filter((model) => ids.includes(model.id));
}

/** No widget has formulas of its own: where they are written then. */
function NoFormulas({ models }: { models: readonly EditorModel[] }) {
  const t = useTranslations("pages.formulas");
  const links = useTranslations("pages.dataLinks");
  return (
    <div className="px-4 py-3">
      <NoData
        links={models.map(({ id, name }) => (
          <DataLink key={id} to={{ kind: "model", id, place: null }}>
            {links("metricsOf", { name })}
          </DataLink>
        ))}
      >
        {t(models.length === 0 ? "none" : "inModel")}
      </NoData>
    </div>
  );
}

/**
 * The calculated fields of each widget, written with the formula editor (F3 task 27). What is applied
 * changes the document as if it had been written in it, and is saved with the rest. The server check says
 * afterwards what is wrong with each formula, in its place.
 */
export function WidgetFormulasPanel({
  document,
  datasets,
  models,
  review,
  disabled,
  onApply,
}: {
  document: DocumentObject | null;
  datasets: readonly EditorDataset[];
  /** Those that can be put on the page: a formula over a model is written in the model. */
  models: readonly EditorModel[];
  /**
   * The problems and warnings of the last check, or `null` if that of this document has not arrived yet.
   */
  review: Problems | null;
  disabled: boolean;
  onApply: (next: DocumentObject) => void;
}) {
  const t = useTranslations("pages.formulas");
  const problemText = useTranslations("pages.problem");
  const widgets = useMemo(() => formulaWidgets(document), [document]);
  const [chosenId, setChosenId] = useState<string | null>(null);
  /**
   * What is being written: in which widget, and if it is a calculated one that was already there, which
   * one was opened (`null` is a new one, with the name of `name`). It is looked for again in each
   * document, which may change in the code while it is open.
   */
  const [editing, setEditing] = useState<{
    widget: string;
    opened: OpenedField | null;
    name: string;
    text: string;
  } | null>(null);

  const widget = widgets.find((one) => one.id === chosenId) ?? widgets[0];
  const dataset = document && widget ? datasetOfWidget(document, widget, datasets) : undefined;
  // Where what is open is now; if it is no longer found, what is written is applied to no field.
  const lost =
    editing !== null &&
    (widget?.id !== editing.widget ||
      (editing.opened !== null &&
        (widget === undefined || placeOf(widget, editing.opened) === null)));
  const at = editing?.opened && widget && !lost ? (placeOf(widget, editing.opened) ?? null) : null;
  const names = useMemo(
    () => (document && widget ? namesForField(document, widget, at, dataset) : []),
    [document, widget, at, dataset],
  );
  const naming = useMemo(() => {
    const measures = widget ? measuresForField(widget, at) : new Set<string>();
    return { kind: "dataset" as const, isMeasure: (one: string) => measures.has(one) };
  }, [widget, at]);

  const parsed = editing === null ? null : parseFormula(editing.text, naming);
  const stored =
    editing && widget && at !== null
      ? widget.calculated.find((one) => one.index === at)
      : undefined;
  // What the server said holds while what is written is what is in the document: the same formula,
  // even if written with different spaces.
  const applied =
    stored?.op === "formula" && parsed?.ok === true && stored.text === printFormula(parsed.formula);
  const reviewed = applied && review !== null;
  const check = useMemo<FormulaCheck>(() => {
    const own = namesCheck(names, dataset);
    if (!reviewed || !widget || at === null || review === null) return own;
    const fromServer = reviewOfField(review, widget, at);
    return (formula) => [...own(formula), ...fromServer];
  }, [names, dataset, reviewed, widget, at, review]);

  if (document === null) return <p className="px-4 py-3 text-muted-foreground">{t("needsJson")}</p>;
  if (widget === undefined) return <NoFormulas models={modelsInUse(document, models)} />;

  const textOf = ({ reason }: FormulaTextProblem) => {
    const key = reason as Parameters<typeof problemText>[0];
    return problemText.has(key) ? problemText(key) : t("problem");
  };
  const taken = new Set([...widget.measures, ...widget.named.map((one) => one.name)]);
  const nameProblem =
    editing === null || editing.opened !== null
      ? null
      : !PAGE_NAME_PATTERN.test(editing.name)
        ? t("nameBad")
        : taken.has(editing.name)
          ? t("nameTaken")
          : null;
  const apply = () => {
    if (editing === null || lost || parsed === null || !parsed.ok || nameProblem !== null) return;
    const next = withFormula(document, widget, at, editing.name, parsed.formula);
    if (next === null) return;
    onApply(next.document);
    // The new one stays open in its place, to see what the check says.
    if (editing.opened === null)
      setEditing({ ...editing, opened: { index: next.index, name: editing.name } });
  };

  return (
    <div className="text-body">
      <div className="flex flex-col gap-3 px-4 py-3">
        <p className="text-caption text-muted-foreground">{t("intro")}</p>
        <Select
          label={t("widget")}
          value={widget.id}
          onChange={(e) => {
            setChosenId(e.target.value);
            setEditing(null);
          }}
        >
          {widgets.map((one) => (
            <option key={one.id} value={one.id}>
              {one.title ?? one.id}
            </option>
          ))}
        </Select>
      </div>

      {widget.calculated.length === 0 ? (
        <p className="border-t px-4 py-3 text-caption text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="divide-y border-t">
          {widget.calculated.map((field) => (
            <li key={field.index} className="flex flex-col gap-2 px-4 py-3">
              <span className="font-strong">{field.name}</span>
              <span className="break-all font-mono text-caption text-muted-foreground">
                {field.text}
              </span>
              {field.op === "formula" ? (
                <div>
                  <Button
                    variant="secondary"
                    aria-label={t("editOf", { name: field.name })}
                    disabled={disabled}
                    onClick={() =>
                      setEditing({
                        widget: widget.id,
                        opened: { index: field.index, name: field.name },
                        name: field.name,
                        text: field.text,
                      })
                    }
                  >
                    {t("edit")}
                  </Button>
                </div>
              ) : (
                <span className="text-caption text-muted-foreground">{t(`kept.${field.op}`)}</span>
              )}
            </li>
          ))}
        </ul>
      )}

      {editing === null ? (
        <div className="border-t px-4 py-3">
          <Button
            disabled={disabled}
            onClick={() => setEditing({ widget: widget.id, opened: null, name: "", text: "" })}
          >
            {t("add")}
          </Button>
        </div>
      ) : (
        <section
          aria-label={editing.opened === null ? t("add") : editing.name}
          className="flex flex-col gap-3 border-t px-4 py-3"
        >
          {editing.opened === null ? (
            <TextField
              label={t("name")}
              hint={t("nameHint")}
              error={editing.name === "" ? undefined : (nameProblem ?? undefined)}
              value={editing.name}
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
            />
          ) : (
            <span className="font-strong">{editing.name}</span>
          )}
          <FormulaEditor
            label={t("formula")}
            hint={widget.aggregated ? t("hintAggregated") : t("hintRows")}
            value={editing.text}
            onChange={(text) => setEditing({ ...editing, text })}
            names={names}
            naming={naming}
            check={check}
            problemText={textOf}
            hiddenFunctions={widget.comparesPeriods ? [] : COMPARING}
          />
          {lost ? (
            <p role="status" className="text-caption text-danger">
              {t("lost")}
            </p>
          ) : null}
          {applied && review === null ? (
            <p role="status" className="text-caption text-muted-foreground">
              {t("checking")}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={disabled || lost || parsed === null || !parsed.ok || nameProblem !== null}
              onClick={apply}
            >
              {t("apply")}
            </Button>
            <Button variant="secondary" onClick={() => setEditing(null)}>
              {t("close")}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}

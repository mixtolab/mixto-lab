"use client";

/** What the fields of a widget are called for whoever builds the page, the same everywhere. */
import { useTranslations } from "next-intl";
import { type BoundField, fieldsOf, levelIn, modelChoiceOf } from "@/lib/page-editor/edit-widget";
import type {
  EditorDataset,
  EditorModel,
  EditorSlot,
  EditorWidgetType,
} from "@/lib/page-editor/model";
import type { DataSource } from "@/lib/page-editor/place-field";
import { useAppFormat } from "@/lib/use-format";

type Dict = Readonly<Record<string, unknown>>;

interface Sources {
  readonly dataset: EditorDataset | null;
  readonly model: EditorModel | null;
}
export const sourcesIn = (source: DataSource | null): Sources => ({
  dataset: source?.kind === "dataset" ? source.dataset : null,
  model: source?.kind === "model" ? source.model : null,
});

/** What each field of a slot is called, and which calculation it is. */
export function useFieldNames({ dataset, model }: Sources) {
  const t = useTranslations("pages.panel");
  const gallery = useTranslations("pages.gallery");
  const columnName = (column: string) =>
    dataset?.columns.find((one) => one.name === column)?.label ?? column;
  return (fields: readonly BoundField[]) =>
    fields.map((field) => {
      if (field.kind === "fixed" && field.chosen) {
        return { name: t("touch.variable"), detail: t("touch.chosen") };
      }
      if (field.kind === "fixed") return { name: field.name, detail: t("formula") };
      if (field.kind === "model") {
        const known = model?.fields.find((one) => one.name === field.name);
        if (known?.own?.kind !== "measure") {
          return { name: known?.label ?? field.name, detail: null };
        }
        const { table, column, agg } = known.own;
        const calculation = gallery(`agg.${agg}`);
        // Two of the same column are told apart by their calculation, as in the chart.
        const repeated =
          fields.filter((one) => {
            const own = one.kind === "model" && model?.fields.find((f) => f.name === one.name)?.own;
            return own && own.kind === "measure" && own.table === table && own.column === column;
          }).length > 1;
        return {
          name: repeated ? `${known.label} (${calculation.toLocaleLowerCase()})` : known.label,
          detail: t("calculationOf", { calculation, column: known.label }),
        };
      }
      const column = columnName(field.column);
      if (field.agg === null) return { name: column, detail: null };
      const calculation = gallery(`agg.${field.agg}`);
      // Two of the same column are told apart by their calculation, as in the chart.
      const repeated =
        fields.filter((one) => one.kind === "column" && one.column === field.column).length > 1;
      return {
        name: repeated ? `${column} (${calculation.toLocaleLowerCase()})` : column,
        detail: t("calculationOf", { calculation, column }),
      };
    });
}

/** How it is calculated or how often it is cut, in one word; `null` if there is nothing to say. */
export function useFieldDetail({ dataset, model }: Sources) {
  const gallery = useTranslations("pages.gallery");
  return (widget: Dict | null, slot: EditorSlot, field: BoundField): string | null => {
    if (field.kind === "column") {
      if (field.agg === null || dataset === null) return null;
      return gallery(`agg.${field.agg}`).toLocaleLowerCase();
    }
    if (field.kind !== "model") return null;
    const calculated = model?.fields.find((one) => one.name === field.name)?.own;
    if (calculated?.kind === "measure") {
      return gallery(`agg.${calculated.agg}`).toLocaleLowerCase();
    }
    if (calculated?.kind === "rows") return gallery("agg.count").toLocaleLowerCase();
    // Only how often it is cut is read: what a variable can choose does not matter here.
    const choice = modelChoiceOf(null, widget, model);
    const level = choice === null ? "" : levelIn(slot, choice, field.name);
    if (level === "") return null;
    const own = model?.fields
      .find((one) => one.name === field.name)
      ?.levels.find((one) => one.name === level)?.label;
    return own ?? gallery(`levels.${level}` as "levels.day").toLocaleLowerCase();
  };
}

/** Inside a sentence a name starts in lower case, unless it is written all in capitals. */
function within(name: string): string {
  const [first = "", second = ""] = name;
  return second === second.toLocaleLowerCase() ? first.toLocaleLowerCase() + name.slice(1) : name;
}

/** The most figures a title names: with more, it says less. */
const MAX_NAMED = 3;

/**
 * What a chart says of itself while nobody names it: what it measures and by what it separates it.
 * `null` if it shows nothing yet.
 */
export function useAutoTitle() {
  const t = useTranslations("pages.strip");
  const format = useAppFormat();
  const gallery = useTranslations("pages.gallery");
  return (type: EditorWidgetType, widget: Dict | null, source: DataSource): string | null => {
    const { dataset, model } = sourcesIn(source);
    const choice = modelChoiceOf(null, widget, model);
    const measures: string[] = [];
    const cuts: string[] = [];
    /** What is counted is each value of a cut: it is not a figure with a name of its own. */
    let counted = false;
    const cutBy = new Set(
      (type.data?.slots ?? [])
        .flatMap((slot) => fieldsOf(widget, slot.name))
        .flatMap((field) => (field.kind === "column" && field.agg === null ? [field.column] : [])),
    );
    for (const slot of type.data?.slots ?? []) {
      // A goal or what goes beside a figure does not say what the chart is about.
      if (slot.min === 0 && slot.roles.every((role) => role === "measure")) continue;
      for (const field of fieldsOf(widget, slot.name)) {
        if (field.kind === "fixed") continue;
        if (field.kind === "model") {
          const found = model?.fields.find((one) => one.name === field.name);
          if (found === undefined) continue;
          const level = choice === null ? "" : levelIn(slot, choice, field.name);
          const own = found.levels.find((one) => one.name === level)?.label;
          const name =
            level === "" ? found.label : (own ?? gallery(`levels.${level}` as "levels.day"));
          (found.role === "measure" ? measures : cuts).push(name);
          continue;
        }
        if (field.agg === "count" && cutBy.has(field.column)) {
          counted = true;
          continue;
        }
        const column = dataset?.columns.find((one) => one.name === field.column);
        (field.agg === null ? cuts : measures).push(column?.label ?? field.column);
      }
    }
    const joined = (names: readonly string[]) =>
      format.list(
        [...new Set(names)]
          .slice(0, MAX_NAMED)
          .map((name, index) => (index === 0 ? name : within(name))),
      );
    if (counted && measures.length === 0)
      return t("titleCount", { cuts: joined(cuts.map(within)) });
    if (measures.length === 0) return cuts.length === 0 ? null : joined(cuts);
    if (cuts.length === 0) return joined(measures);
    return t("titleBy", { measures: joined(measures), cuts: joined(cuts.map(within)) });
  };
}

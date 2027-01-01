/**
 * What the measures, cuts, tables and columns of a model are called in a formula (ADR 0390): the same
 * as in the list beside the page.
 */
import {
  type FormulaVocabulary,
  type FormulaWords,
  formulaWords,
  type Named,
  type NamedColumn,
} from "@/lib/formula-editor/words";
import type { EditorModel, EditorModelField } from "./model";
import { calculationFor } from "./own-columns";

/** With the columns of each table (`withTableColumns`), which bring what each one is called. */
export function vocabularyOf(model: EditorModel): FormulaVocabulary {
  const declared = model.fields.filter((one) => one.own === undefined);
  const named = ({ name, label }: EditorModelField): Named => ({ name, label });
  const cuts = declared.filter((one) => one.role === "dimension");
  return {
    measures: declared.filter((one) => one.role === "measure").map(named),
    cuts: cuts.map(named),
    tables: (model.tables ?? []).map((table) => ({
      name: table.name,
      label: table.label,
      columns: (table.columns ?? []).map((column): NamedColumn => {
        // A cut of the model is what its column is called there. The common date is of many.
        const cut = cuts.find(
          ({ levelRequired, columns }) =>
            !levelRequired &&
            columns?.some((one) => one.table === table.name && one.column === column.name),
        );
        return {
          name: column.name,
          label: cut?.label ?? column.label,
          usual: calculationFor(model, table.name, column),
          cut: cut?.name ?? null,
          ...(column.hidden === true ? { hidden: true } : {}),
        };
      }),
    })),
  };
}

const known = new WeakMap<EditorModel, FormulaWords>();
/** Worked out once for each model as it is seen. */
export function wordsOf(model: EditorModel): FormulaWords {
  const found = known.get(model) ?? formulaWords(vocabularyOf(model));
  known.set(model, found);
  return found;
}

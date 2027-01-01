"use client";

/**
 * The measures that are being written beside the page (ADR 0390): which one is open, what the list
 * writes in its formula, and where each one is left. What was written stays while the editor is open,
 * unless whoever writes it leaves it.
 */
import { namesIn } from "@mixto/core/formula";
import { type RefObject, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FormulaHandle } from "@/components/formula-editor/formula-editor";
import type { FormulaName } from "@/lib/formula-editor/assist";
import type { FormulaWords } from "@/lib/formula-editor/words";
import type { DataGroup, DataRow } from "@/lib/page-editor/data-list";
import {
  draftOf,
  type MeasureDraft,
  type MeasureGround,
  nameProblem,
  newDraft,
  type ReadMeasure,
  readDraft,
} from "@/lib/page-editor/measure-draft";
import type { DocumentObject, EditorDataset, EditorModel } from "@/lib/page-editor/model";
import { wordsOf } from "@/lib/page-editor/model-words";
import {
  formulasOver,
  inTheModel,
  type LeftInModel,
  leftInModel,
  pageMeasures,
  removeMeasure,
  withThoseOfPage,
  writeMeasure,
} from "@/lib/page-editor/page-measures";
import { type DataBrings, usePublishedModel } from "./data-brings";

export interface Writing {
  readonly draft: MeasureDraft;
  readonly model: EditorModel;
  readonly words: FormulaWords;
  /** `null` while what is published of the model is not known. */
  readonly ground: MeasureGround | null;
  readonly read: ReadMeasure | null;
  readonly formula: RefObject<FormulaHandle | null>;
  readonly change: (part: Partial<MeasureDraft>) => void;
  /** What a row of the list writes in the formula; `null` if it has no place in it. */
  readonly nameOf: (group: DataGroup, row: DataRow) => FormulaName | null;
  /** Whether the formula already names it. */
  readonly names: (group: DataGroup, row: DataRow) => boolean;
  /** Leaves it as it is, to go on later. */
  readonly close: () => void;
  readonly discard: () => void;
  /** Leaves it done, for this page or for every one. */
  readonly finish: () => void;
  readonly remove: () => void;
  /** It is being left in the model. */
  readonly busy: boolean;
  readonly failed: { readonly code: string; readonly reason: string | null } | null;
}

export type MeasureDesk = ReturnType<typeof useMeasureDesk>;

interface Kept {
  readonly start: MeasureDraft;
  readonly now: MeasureDraft;
}
const keyOf = (modelId: string, name: string | null) => `${modelId} ${name ?? ""}`;

export function useMeasureDesk({
  document,
  models,
  datasets,
  brings,
  onEdit,
  onLeft,
  onMade,
  onRefresh,
}: {
  document: DocumentObject | null;
  /** With the measures of the page. */
  models: readonly EditorModel[];
  datasets: readonly EditorDataset[];
  brings: DataBrings;
  onEdit: (next: DocumentObject) => void;
  /** Its model has them from now on: what can be used has to offer them already. */
  onLeft: (left: readonly LeftInModel[]) => void;
  /** There is one more measure, of the page or of its model. */
  onMade: (made: { modelId: string; name: string; label: string; shared: boolean }) => void;
  /** What is published of a model changed: what the page can use is read again. */
  onRefresh: () => void;
}) {
  const [kept, setKept] = useState<Readonly<Record<string, Kept>>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Writing["failed"]>(null);
  const formula = useRef<FormulaHandle>(null);

  const draft = open === null ? null : (kept[open]?.now ?? null);
  const found = draft === null ? undefined : models.find((one) => one.id === draft.modelId);
  // One that was undone meanwhile is not there to be changed.
  const gone = draft !== null && draft.name !== null && !pageMeasures(document).has(draft.name);
  const model = gone ? undefined : found;

  const { published } = usePublishedModel(brings, model?.id ?? null);
  const whole = published?.document ?? null;
  const { currency } = brings.environment;
  const ground = useMemo<MeasureGround | null>(
    () =>
      model === undefined || whole === null
        ? null
        : {
            published: withThoseOfPage(whole, document, model.id),
            model,
            datasets,
            currency: currency ?? null,
          },
    [whole, document, model, datasets, currency],
  );
  const read = useMemo(
    () =>
      ground === null || draft === null ? null : readDraft(ground, draft, wordsOf(ground.model)),
    [ground, draft],
  );

  const close = () => {
    setFailed(null);
    setOpen(null);
    if (open === null) return;
    // What nobody changed is opened again as it is by then.
    setKept(({ [open]: own, ...rest }) =>
      own === undefined || JSON.stringify(own.start) === JSON.stringify(own.now)
        ? rest
        : { ...rest, [open]: own },
    );
  };
  const forget = () => {
    setFailed(null);
    setOpen(null);
    if (open !== null) setKept(({ [open]: _own, ...rest }) => rest);
  };

  const start = (of: EditorModel, name: string | null) => {
    const key = keyOf(of.id, name);
    const measure = name === null ? undefined : pageMeasures(document).get(name);
    if (name !== null && measure === undefined) return;
    if (kept[key] === undefined) {
      const first =
        name === null || measure === undefined
          ? newDraft(of.id)
          : draftOf(of.id, name, measure, wordsOf(of));
      setKept((all) => ({ ...all, [key]: { start: first, now: first } }));
    }
    setFailed(null);
    setOpen(key);
  };

  // What was left in the model is asked to it at once, over the page as it is by then: saving right
  // after would save the one of before, and the page would be unsaved again.
  const [moved, setMoved] = useState<{
    readonly modelId: string;
    readonly name: string;
    readonly label: string;
    readonly names: Readonly<Record<string, string>>;
    readonly left: readonly LeftInModel[];
  } | null>(null);
  useLayoutEffect(() => {
    if (moved === null) return;
    setMoved(null);
    brings.models.grow(
      moved.modelId,
      Object.fromEntries(moved.left.map(({ field, measure }) => [field.name, measure])),
    );
    onLeft(moved.left);
    if (document === null) return;
    const mine = pageMeasures(document);
    if (Object.keys(moved.names).some((name) => mine.has(name))) {
      onEdit(inTheModel(document, moved.names));
    }
    onMade({ ...moved, shared: true });
  }, [moved, document, brings.models, onEdit, onLeft, onMade]);

  const finish = async () => {
    const written = read?.written ?? null;
    if (draft === null || model === undefined || document === null || written === null) return;
    if (busy || read?.sound !== true || nameProblem(model, draft) !== null) return;
    const made = writeMeasure(document, model, draft.name, written);
    const { label } = written;
    if (draft.scope === "page") {
      onEdit(made.document);
      forget();
      if (draft.name === null) {
        onMade({ modelId: model.id, name: made.name, label, shared: false });
      }
      return;
    }
    setBusy(true);
    setFailed(null);
    const result = await brings.client.addMeasures(model.id, {
      measures: formulasOver(made.document, model.id, [made.name]),
      note: null,
    });
    setBusy(false);
    if (!result.ok) {
      setFailed({ code: result.code, reason: result.reason ?? null });
      return;
    }
    const { names } = result.value;
    setMoved({
      modelId: model.id,
      name: names[made.name] ?? made.name,
      label,
      names,
      left: leftInModel(model, made.document, names),
    });
    forget();
    onRefresh();
  };

  const uses = useMemo(() => {
    const written = read?.written;
    if (!written) return NOTHING;
    const { measures, columns, tables } = namesIn(written.formula);
    return new Set([
      ...measures.map((one) => JSON.stringify([one.name])),
      ...tables.map((one) => JSON.stringify([one.name, null])),
      ...columns.map((one) => JSON.stringify([one.table ?? null, one.name])),
    ]);
  }, [read]);

  const writing = ((): Writing | null => {
    if (draft === null || model === undefined || open === null) return null;
    const words = wordsOf(model);
    /** The measure a row is, if it is one. */
    const measureAt = ({ datum }: DataRow) =>
      datum?.kind === "model" && datum.field.role === "measure" && datum.model.id === model.id
        ? datum.field.name
        : null;
    const own = (group: DataGroup, { datum }: DataRow) =>
      group.table !== null &&
      datum !== null &&
      datum.kind !== "column" &&
      datum.model.id === model.id;
    return {
      draft,
      model,
      words,
      ground,
      read,
      formula,
      change: (part) => {
        setFailed(null);
        setKept((all) => {
          const before = all[open];
          return before === undefined
            ? all
            : { ...all, [open]: { ...before, now: { ...before.now, ...part } } };
        });
      },
      nameOf: (group, row) => {
        const measure = measureAt(row);
        if (measure !== null) return measure === draft.name ? null : words.measure(measure);
        if (group.table === null || !own(group, row)) return null;
        return row.column === null
          ? words.rows(group.table)
          : words.column(group.table, row.column);
      },
      names: (group, row) => {
        const measure = measureAt(row);
        if (measure !== null) return uses.has(JSON.stringify([measure]));
        return own(group, row) && uses.has(JSON.stringify([group.table, row.column]));
      },
      close,
      discard: forget,
      finish: () => void finish(),
      remove: () => {
        const next =
          document === null || draft.name === null ? null : removeMeasure(document, draft.name);
        if (next === null) return;
        onEdit(next);
        forget();
      },
      busy,
      failed,
    };
  })();
  return { writing, start };
}

const NOTHING: ReadonlySet<string> = new Set();

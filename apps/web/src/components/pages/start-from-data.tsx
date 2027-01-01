"use client";

/**
 * Starting a new page from a dataset (ADR 0377): what is proposed for it, each piece accepted or not
 * and with the type it is going to be, and what the dataset needs to be asked. No type is named.
 */
import { writtenNumbers } from "@mixto/core/format";
import { useLocale, useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { inputClass } from "@/components/forms/classes";
import { engineLocale } from "@/lib/engine-locale";
import { parameterInput, pendingParameters } from "@/lib/page-editor/insert-widget";
import type { EditorDataset, EditorWidgetType, LocalizedName } from "@/lib/page-editor/model";
import { type ProposedOption, proposePage } from "@/lib/page-editor/propose-page";
import { useAppFormat } from "@/lib/use-format";
import { ParameterField } from "./widget-gallery";

export function useStartFromData({
  datasets,
  widgets,
  formatLocale,
}: {
  datasets: readonly EditorDataset[];
  widgets: readonly EditorWidgetType[];
  formatLocale: { data: string; space: string };
}) {
  const locale = useLocale();
  const local = (text: LocalizedName) => (locale.startsWith("es") ? text.es : text.en);
  const numbers = useMemo(
    () => writtenNumbers(engineLocale(formatLocale.data, formatLocale.space)),
    [formatLocale.data, formatLocale.space],
  );
  const [datasetId, setDatasetId] = useState("");
  const [rejected, setRejected] = useState<ReadonlySet<string>>(new Set());
  const [chosen, setChosen] = useState<Readonly<Record<string, string>>>({});
  const [written, setWritten] = useState<Readonly<Record<string, string>>>({});
  const dataset = datasets.find((d) => d.id === datasetId) ?? null;
  const pieces = dataset === null ? [] : proposePage(widgets, dataset, (type) => local(type.name));
  const pick = (piece: (typeof pieces)[number]): ProposedOption =>
    piece.options.find((o) => o.type.type === chosen[piece.kind]) ?? piece.options[0];
  const accepted = pieces.filter((p) => !rejected.has(p.kind)).map(pick);
  const pending = dataset === null || accepted.length === 0 ? [] : pendingParameters({}, dataset);
  const values = Object.fromEntries(
    pending.map((p) => [p.name, parameterInput(p, written[p.name] ?? "", numbers)]),
  );
  return {
    datasets,
    dataset,
    pieces,
    pick,
    accepted,
    rejected,
    pending,
    values,
    written,
    numbers,
    local,
    /** Nothing that is asked is missing. */
    ready: pending.every((p) => values[p.name] !== undefined),
    choose(id: string) {
      setDatasetId(id);
      // What was said of one dataset says nothing of another.
      setRejected(new Set());
      setChosen({});
      setWritten({});
    },
    accept(kind: string, on: boolean) {
      setRejected((before) => {
        const next = new Set(before);
        if (on) next.delete(kind);
        else next.add(kind);
        return next;
      });
    },
    retype: (kind: string, type: string) => setChosen((all) => ({ ...all, [kind]: type })),
    write: (name: string, value: string) => setWritten((all) => ({ ...all, [name]: value })),
  };
}

export function StartFromData({ start }: { start: ReturnType<typeof useStartFromData> }) {
  const t = useTranslations("pages.new.from");
  const format = useAppFormat();
  const { dataset, pieces, local, numbers } = start;
  if (start.datasets.length === 0) return null;
  const labelOf = (name: string) => dataset?.columns.find((c) => c.name === name)?.label ?? name;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="new-dataset" className="text-body font-emphasis">
          {t("dataset")}
        </label>
        <select
          id="new-dataset"
          className={inputClass}
          value={dataset?.id ?? ""}
          onChange={(event) => start.choose(event.target.value)}
        >
          <option value="">{t("blank")}</option>
          {start.datasets.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </div>
      {dataset === null ? null : pieces.length === 0 ? (
        <p role="status" className="text-caption text-muted-foreground">
          {t("nothing")}
        </p>
      ) : (
        <fieldset className="flex flex-col gap-2">
          <legend className="pb-1 text-body font-emphasis">{t("proposal")}</legend>
          <p className="text-caption text-muted-foreground">{t("hint")}</p>
          <ul className="flex flex-col gap-2">
            {pieces.map((piece) => {
              const option = start.pick(piece);
              const name = local(option.type.name);
              return (
                <li key={piece.kind} className="flex flex-col gap-1 rounded-theme border p-3">
                  <label className="flex items-center gap-2 text-body">
                    <input
                      type="checkbox"
                      checked={!start.rejected.has(piece.kind)}
                      onChange={(event) => start.accept(piece.kind, event.target.checked)}
                    />
                    <span className="font-emphasis">{t(`kind.${piece.kind}`)}</span>
                  </label>
                  <p className="text-caption text-muted-foreground">
                    {t("reads", { name, columns: format.list(option.columns.map(labelOf)) })}
                  </p>
                  {piece.options.length > 1 ? (
                    <select
                      className={inputClass}
                      aria-label={t("typeOf", { piece: t(`kind.${piece.kind}`) })}
                      value={option.type.type}
                      onChange={(event) => start.retype(piece.kind, event.target.value)}
                    >
                      {piece.options.map(({ type }) => (
                        <option key={type.type} value={type.type}>
                          {local(type.name)}
                        </option>
                      ))}
                    </select>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </fieldset>
      )}
      {start.pending.map((parameter) => (
        <ParameterField
          key={parameter.name}
          parameter={parameter}
          value={start.written[parameter.name] ?? ""}
          unreadable={
            (start.written[parameter.name] ?? "").trim() !== "" &&
            start.values[parameter.name] === undefined
          }
          numbers={numbers}
          onChange={(value) => start.write(parameter.name, value)}
        />
      ))}
    </div>
  );
}

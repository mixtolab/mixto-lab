"use client";

import { useTranslations } from "next-intl";
/**
 * Las métricas y los cortes de cada ranura, cuando el widget pregunta a un modelo de datos (ADR
 * 0246). No se elige cómo sumar: la métrica ya lo trae.
 */
import { useId, useState } from "react";
import { buttonSecondary, inputClass } from "@/components/forms/classes";
import type {
  EditorModelField,
  EditorSlot,
  EditorWidgetType,
  LocalizedName,
} from "@/lib/page-editor/model";
import {
  levelOf,
  levelsFor,
  type ModelChoice,
  modelFieldsFor,
  nextModelPick,
  rawFits,
} from "@/lib/page-editor/model-widget";

export function ModelFields({
  type,
  choice,
  local,
  onChange,
}: {
  type: EditorWidgetType;
  choice: ModelChoice;
  local: (text: LocalizedName) => string;
  onChange: (choice: ModelChoice) => void;
}) {
  const t = useTranslations("pages.gallery");
  return (
    <>
      <p className="text-caption text-muted-foreground">{t("modelHint")}</p>
      {(type.data?.slots ?? []).map((slot) => (
        <ModelSlot
          key={slot.name}
          slot={slot}
          label={local(slot.label)}
          choice={choice}
          onChange={onChange}
        />
      ))}
    </>
  );
}

/**
 * Una llave propia por fila. Un campo no tiene identidad (su nombre puede repetirse y cambia al
 * elegir otro) y su lugar se corre al quitar uno anterior: con la llave, cada fila conserva lo suyo.
 */
function useRowKeys(length: number) {
  const [known, setKnown] = useState<readonly number[]>([]);
  let keys = known;
  if (keys.length !== length) {
    const first = Math.max(-1, ...keys) + 1;
    const added = Array.from({ length: Math.max(0, length - keys.length) }, (_, i) => first + i);
    keys = [...keys.slice(0, length), ...added];
    setKnown(keys);
  }
  return {
    keys,
    remove: (index: number) => setKnown(keys.filter((_, i) => i !== index)),
  };
}

function ModelSlot({
  slot,
  label,
  choice,
  onChange,
}: {
  slot: EditorSlot;
  label: string;
  choice: ModelChoice;
  onChange: (choice: ModelChoice) => void;
}) {
  const t = useTranslations("pages.gallery");
  const id = useId();
  const fields = modelFieldsFor(slot, choice.model);
  const picks = choice.picks[slot.name] ?? [];
  const rows = useRowKeys(picks.length);
  const next = picks.length < slot.max ? nextModelPick(slot, choice) : null;
  const measures = fields.filter((f) => f.role === "measure");
  const cuts = fields.filter((f) => f.role === "dimension");
  /** La ranura acepta solo métricas, solo cortes o los dos. */
  const kind = cuts.length === 0 ? "metric" : measures.length === 0 ? "cut" : "field";
  const addLabel = { metric: "addMetric", cut: "addCut", field: "addField" } as const;
  const setPicks = (list: readonly string[]) =>
    onChange({ ...choice, picks: { ...choice.picks, [slot.name]: list } });
  const options = (list: readonly EditorModelField[]) =>
    list.map((f) => (
      <option key={f.name} value={f.name}>
        {f.label}
      </option>
    ));
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="font-strong">{slot.min > 0 ? t("slotRequired", { label }) : label}</legend>
      {picks.map((name, index) => {
        const field = fields.find((f) => f.name === name);
        const levels = field ? levelsFor(slot, field) : [];
        const help = field?.description ? `${id}-${index}` : undefined;
        return (
          <div key={rows.keys[index]} className="flex flex-col gap-2 rounded-theme border p-2">
            <select
              className={inputClass}
              aria-label={`${label}: ${t(kind)}`}
              aria-describedby={help}
              value={name}
              onChange={(event) =>
                setPicks(picks.map((p, i) => (i === index ? event.target.value : p)))
              }
            >
              {kind === "field" ? (
                <>
                  <optgroup label={t("metricsGroup")}>{options(measures)}</optgroup>
                  <optgroup label={t("cutsGroup")}>{options(cuts)}</optgroup>
                </>
              ) : (
                options(fields)
              )}
            </select>
            {help ? (
              <span id={help} className="text-caption text-muted-foreground">
                {field?.description}
              </span>
            ) : null}
            {field && levels.length > 0 ? (
              <label className="flex flex-col gap-1">
                <span className="text-caption font-emphasis">{t("every")}</span>
                <select
                  className={inputClass}
                  value={levelOf(slot, field, choice.levels[name])}
                  onChange={(event) =>
                    onChange({
                      ...choice,
                      levels: { ...choice.levels, [name]: event.target.value },
                    })
                  }
                >
                  {rawFits(slot, field) ? <option value="">{t("levels.raw")}</option> : null}
                  {levels.map((level) => (
                    <option key={level.name} value={level.name}>
                      {level.label ?? t(`levels.${level.name}` as Parameters<typeof t>[0])}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <button
              type="button"
              className="min-h-control self-start text-caption font-emphasis text-muted-foreground underline-offset-4 hover:text-foreground hover:underline md:min-h-6"
              onClick={() => {
                rows.remove(index);
                setPicks(picks.filter((_, i) => i !== index));
              }}
            >
              {t("removeField", { column: field?.label ?? name })}
            </button>
          </div>
        );
      })}
      {next !== null ? (
        <button
          type="button"
          className={`self-start ${buttonSecondary}`}
          onClick={() => setPicks([...picks, next])}
        >
          {t(addLabel[kind])}
        </button>
      ) : null}
    </fieldset>
  );
}

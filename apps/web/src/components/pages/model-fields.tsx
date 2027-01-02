"use client";

import { useTranslations } from "next-intl";
/**
 * The metrics and cuts of each slot, when the widget asks a data model (ADR 0246). How to add up is
 * only chosen for a column the model does not declare (ADR 0368): a metric already brings it.
 */
import { useId, useState } from "react";
import { buttonSecondary, inputClass } from "@/components/forms/classes";
import type {
  EditorModelField,
  EditorSlot,
  EditorWidgetType,
  LocalizedName,
} from "@/lib/page-editor/model";
import { levelOf, levelsFor, rawFits } from "@/lib/page-editor/model-slots";
import {
  type ModelChoice,
  modelFieldsFor,
  withField,
  withNext,
} from "@/lib/page-editor/model-widget";
import { type LooseUse, looseAt, usedAs } from "@/lib/page-editor/own-columns";
import { entering, looseFor, usesIn } from "@/lib/page-editor/place-field";
import { ChangeLink, NoData } from "./data-links";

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
 * A key of its own per row. A field has no identity (its name may repeat and changes on choosing
 * another) and its place shifts on removing an earlier one: with the key, each row keeps its own.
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

/** The value of a column of a table in a list. No name of a model starts like this. */
const looseKey = (table: string, column: string | null) => JSON.stringify([table, column]);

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
  const { model } = choice;
  const fields = modelFieldsFor(slot, model).filter((one) => one.own === undefined);
  const loose = looseFor(slot, model);
  const picks = choice.picks[slot.name] ?? [];
  const links = useTranslations("pages.dataLinks");
  const takesCuts = slot.roles.includes("dimension");
  const rows = useRowKeys(picks.length);
  const room = picks.length < slot.max;
  const next = room ? withNext(slot, choice) : null;
  const measures = fields.filter((f) => f.role === "measure");
  const cuts = fields.filter((f) => f.role === "dimension");
  /** The slot accepts only metrics, only cuts or both. */
  const kind = !takesCuts ? "metric" : slot.roles.includes("measure") ? "field" : "cut";
  const addLabel = { metric: "addMetric", cut: "addCut", field: "addField" } as const;
  const setPicks = (list: readonly string[]) =>
    onChange({ ...choice, picks: { ...choice.picks, [slot.name]: list } });
  const options = (list: readonly EditorModelField[]) =>
    list.map((f) => (
      <option key={f.name} value={f.name}>
        {f.label}
      </option>
    ));
  const groups = (
    <>
      {measures.length === 0 ? null : (
        <optgroup label={t("metricsGroup")}>{options(measures)}</optgroup>
      )}
      {cuts.length === 0 ? null : <optgroup label={t("cutsGroup")}>{options(cuts)}</optgroup>}
      {loose.map(({ table, columns }) => (
        <optgroup key={table.name} label={table.label ?? table.name}>
          {columns.map((column) => (
            <option key={column.name} value={looseKey(table.name, column.name)}>
              {column.label ?? column.name}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
  /** Puts in that place what was chosen in its list: something of the model, or one of its columns. */
  const choose = (index: number, value: string, use?: LooseUse) => {
    const [table, column] = value.startsWith("[") ? (JSON.parse(value) as string[]) : [];
    const found = table === undefined ? null : looseAt(model, table, column ?? null);
    if (found === null) {
      setPicks([...picks.slice(0, index), value, ...picks.slice(index + 1)]);
      return;
    }
    const brought = entering(slot, { kind: "loose", model, ...found }, use);
    if (brought !== null) onChange(withField(slot, choice, brought, index));
  };
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="font-strong">{slot.min > 0 ? t("slotRequired", { label }) : label}</legend>
      {picks.map((name, index) => {
        const field = model.fields.find((f) => f.name === name);
        const own = field?.own;
        const value =
          own === undefined ? name : looseKey(own.table, own.kind === "rows" ? null : own.column);
        const uses = own && field ? usesIn(slot, { kind: "model", model, field }) : [];
        const levels = field ? levelsFor(slot, field) : [];
        const help = field?.description ? `${id}-${index}` : undefined;
        return (
          <div key={rows.keys[index]} className="flex flex-col gap-2 rounded-theme border p-2">
            <select
              className={inputClass}
              aria-label={`${label}: ${t(kind)}`}
              aria-describedby={help}
              value={value}
              onChange={(event) => choose(index, event.target.value)}
            >
              {own?.kind === "rows" ? <option value={value}>{field?.label}</option> : null}
              {loose.length > 0 || kind === "field" ? groups : options(fields)}
            </select>
            {own && uses.length > 1 ? (
              <label className="flex flex-col gap-1">
                <span className="text-caption font-emphasis">{t("how")}</span>
                <select
                  className={inputClass}
                  value={usedAs(own) ?? ""}
                  onChange={(event) =>
                    choose(
                      index,
                      value,
                      event.target.value === "" ? null : (event.target.value as LooseUse),
                    )
                  }
                >
                  {uses.map((use) => (
                    <option key={use ?? ""} value={use ?? ""}>
                      {use === null ? t("group") : t(`agg.${use === "count_rows" ? "count" : use}`)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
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
          onClick={() => onChange(next)}
        >
          {t(addLabel[kind])}
        </button>
      ) : room && slot.goalOf !== undefined && fields.length + loose.length > 0 ? (
        // What another is looked at against is not proposed: the person chooses it.
        <select
          className={inputClass}
          aria-label={`${label}: ${t(addLabel[kind])}`}
          value=""
          onChange={(event) => {
            if (event.target.value !== "") choose(picks.length, event.target.value);
          }}
        >
          <option value="">{t(addLabel[kind])}</option>
          {loose.length > 0 || kind === "field" ? groups : options(fields)}
        </select>
      ) : null}
      {fields.length === 0 && loose.length === 0 ? (
        <NoData
          links={
            <ChangeLink
              to={{
                kind: "model",
                id: choice.model.id,
                place: takesCuts ? null : { kind: "new-measure" },
              }}
              wanted={{
                kind: "change",
                about: { kind: "model", id: choice.model.id },
                name: choice.model.name,
              }}
            >
              {links(takesCuts ? "addCuts" : "addMetrics")}
            </ChangeLink>
          }
        >
          {links(takesCuts ? "noCutsHere" : "noMetricsHere", { name: choice.model.name })}
        </NoData>
      ) : null}
    </fieldset>
  );
}

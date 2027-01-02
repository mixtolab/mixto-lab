"use client";

import {
  DATASET_PARAMETER_TYPES,
  DATE_PRESETS,
  type DatasetColumn,
  type DatasetParameter,
  type DatasetParameterType,
  type DatasetProblem,
  RANGE_PRESETS,
} from "@mixto/core";
import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonSecondary } from "@/components/state-panel";
import type { Messages } from "@/i18n/messages";
import {
  changeParameterType,
  freeParameterName,
  listToText,
  newParameter,
  optionsToText,
  parseCountText,
  parseListText,
  parseNumberText,
  parseOptionsText,
} from "@/lib/parameter-form";
import { BufferedInput } from "./buffered-input";

function Labeled({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-caption font-emphasis text-muted-foreground">
        {label}
      </label>
      {children}
    </div>
  );
}

const PROBLEM_KEYS: readonly string[] = [
  "reserved_name",
  "duplicate_name",
  "default_invalid",
  "min_above_max",
  "invalid_date",
  "days_mismatch",
  "duplicate_option",
  "invalid_name",
  "invalid_value",
  "range_column_missing",
  "range_column_ambiguous",
  "range_column_not_date",
];

/** The key of the text of a definition problem; the unknown is said as a value that does not serve. */
type ProblemKey = keyof Messages["datasets"]["parameters"]["problems"];
function problemKey(problem: string): ProblemKey {
  return (PROBLEM_KEYS.includes(problem) ? problem : "invalid_value") as ProblemKey;
}

/**
 * The problems of a parameter, by its place in the list, without repeating the same text. The whole
 * place is compared: `parameters[1]` is not the start of `parameters[10]`.
 */
export function problemsOfParameter(
  problems: readonly DatasetProblem[],
  index: number,
): ProblemKey[] {
  const at = `parameters[${index}]`;
  const mine = problems.filter((x) => x.path === at || x.path.startsWith(`${at}.`));
  return [...new Set(mine.map((x) => problemKey(x.problem)))];
}

const numberOrNull = (text: string) => parseNumberText(text);
const numberText = (value: number | null) => (value === null ? "" : String(value));
const countOrNull = (text: string) => parseCountText(text);

export function ParametersPanel({
  parameters,
  columns,
  onChange,
  undeclared,
  problems,
  readOnly = false,
}: {
  parameters: DatasetParameter[];
  /** The columns of the last measured result: the date of a range is chosen from them. */
  columns: readonly DatasetColumn[];
  onChange: (parameters: DatasetParameter[]) => void;
  /** Names the query uses with `{{...}}` that are not yet declared. */
  undeclared: string[];
  problems: DatasetProblem[];
  readOnly?: boolean;
}) {
  const t = useTranslations("datasets");

  const replace = (index: number, next: DatasetParameter) =>
    onChange(parameters.map((p, i) => (i === index ? next : p)));
  const remove = (index: number) => onChange(parameters.filter((_, i) => i !== index));
  const add = (name?: string) =>
    onChange([...parameters, newParameter("text", name ?? freeParameterName(parameters))]);

  return (
    <div className="flex flex-col gap-4">
      {undeclared.length > 0 ? (
        <div role="status" className="flex flex-col gap-2 rounded-theme border px-3 py-2 text-body">
          <p>{t("parameters.undeclared")}</p>
          <ul className="flex flex-wrap gap-2">
            {undeclared.map((name) => (
              <li key={name} className="max-w-full">
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => add(name)}
                  className={`${buttonSecondary} h-auto min-h-8 max-w-full px-3 py-1`}
                >
                  <span className="text-left font-mono break-all whitespace-normal">
                    {t("parameters.declare", { name })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {parameters.length === 0 ? (
        <p className="text-body text-muted-foreground">{t("parameters.empty")}</p>
      ) : null}

      <ul className="flex flex-col gap-4">
        {parameters.map((p, index) => {
          const id = `param-${index}`;
          const mine = problemsOfParameter(problems, index);
          return (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: the name is edited in the same field
              key={index}
              className="flex flex-col gap-3 rounded-theme border bg-surface p-4 text-surface-foreground"
            >
              <div className="grid gap-3 @sm:grid-cols-2 @3xl:grid-cols-4">
                <Labeled id={`${id}-name`} label={t("parameters.name")}>
                  <input
                    id={`${id}-name`}
                    value={p.name}
                    readOnly={readOnly}
                    onChange={(e) => replace(index, { ...p, name: e.target.value })}
                    className={`${inputClass} font-mono`}
                    spellCheck={false}
                  />
                </Labeled>
                <Labeled id={`${id}-label`} label={t("parameters.label")}>
                  <input
                    id={`${id}-label`}
                    value={p.label ?? ""}
                    readOnly={readOnly}
                    onChange={(e) =>
                      replace(index, { ...p, label: e.target.value === "" ? null : e.target.value })
                    }
                    className={inputClass}
                  />
                </Labeled>
                <Labeled id={`${id}-type`} label={t("parameters.type")}>
                  <select
                    id={`${id}-type`}
                    value={p.type}
                    disabled={readOnly}
                    onChange={(e) =>
                      replace(index, changeParameterType(p, e.target.value as DatasetParameterType))
                    }
                    className={inputClass}
                  >
                    {DATASET_PARAMETER_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {t(`parameters.types.${type}`)}
                      </option>
                    ))}
                  </select>
                </Labeled>
                <div className="flex items-end justify-between gap-3">
                  <label className="flex h-control items-center gap-2 text-body">
                    <input
                      type="checkbox"
                      checked={p.required}
                      disabled={readOnly}
                      onChange={(e) => replace(index, { ...p, required: e.target.checked })}
                    />
                    {t("parameters.required")}
                  </label>
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => remove(index)}
                    aria-label={t("parameters.remove", { name: p.name })}
                    className={`${buttonSecondary} size-10 px-0`}
                  >
                    <Trash2 aria-hidden className="size-4" />
                  </button>
                </div>
              </div>

              <TypeFields
                id={id}
                parameter={p}
                columns={columns}
                readOnly={readOnly}
                onChange={(next) => replace(index, next)}
              />

              {mine.length > 0 ? (
                <ul role="alert" className="flex flex-col gap-1 text-caption text-danger">
                  {mine.map((key) => (
                    <li key={key}>{t(`parameters.problems.${key}`, { name: p.name })}</li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>

      <div>
        <button
          type="button"
          disabled={readOnly}
          onClick={() => add()}
          className={`${buttonSecondary} gap-2`}
        >
          <Plus aria-hidden className="size-4" />
          {t("parameters.add")}
        </button>
      </div>
    </div>
  );
}

/**
 * The columns that can carry the date of a range: the dates of the measured result, without
 * repeating. The one already chosen always goes, even if the query no longer brings it: that way it
 * is seen which it is, and its problem comes out next to the parameter.
 */
export function rangeColumnChoices(
  columns: readonly DatasetColumn[],
  chosen: string | null,
): string[] {
  const names = columns
    .filter((c) => c.type === "date" || c.type === "datetime")
    .map((c) => c.name);
  if (chosen !== null) names.push(chosen);
  return [...new Set(names)];
}

function TypeFields({
  id,
  parameter: p,
  columns,
  onChange,
  readOnly,
}: {
  id: string;
  parameter: DatasetParameter;
  columns: readonly DatasetColumn[];
  onChange: (next: DatasetParameter) => void;
  readOnly: boolean;
}) {
  const t = useTranslations("datasets.parameters");
  const grid = "grid gap-3 @sm:grid-cols-2 @3xl:grid-cols-4";

  switch (p.type) {
    case "text":
      return (
        <div className={grid}>
          <Labeled id={`${id}-default`} label={t("default")}>
            <input
              id={`${id}-default`}
              value={p.default ?? ""}
              readOnly={readOnly}
              onChange={(e) =>
                onChange({ ...p, default: e.target.value === "" ? null : e.target.value })
              }
              className={inputClass}
            />
          </Labeled>
          <Labeled id={`${id}-minLength`} label={t("minLength")}>
            <BufferedInput
              id={`${id}-minLength`}
              value={p.validation.minLength}
              parse={countOrNull}
              format={numberText}
              inputMode="numeric"
              onValue={(v) => onChange({ ...p, validation: { ...p.validation, minLength: v } })}
            />
          </Labeled>
          <Labeled id={`${id}-maxLength`} label={t("maxLength")}>
            <BufferedInput
              id={`${id}-maxLength`}
              value={p.validation.maxLength}
              parse={countOrNull}
              format={numberText}
              inputMode="numeric"
              onValue={(v) => onChange({ ...p, validation: { ...p.validation, maxLength: v } })}
            />
          </Labeled>
        </div>
      );
    case "number":
      return (
        <div className={grid}>
          <Labeled id={`${id}-default`} label={t("default")}>
            <BufferedInput
              id={`${id}-default`}
              value={p.default}
              parse={numberOrNull}
              format={numberText}
              inputMode="decimal"
              onValue={(v) => onChange({ ...p, default: v })}
            />
          </Labeled>
          <Labeled id={`${id}-min`} label={t("min")}>
            <BufferedInput
              id={`${id}-min`}
              value={p.validation.min}
              parse={numberOrNull}
              format={numberText}
              inputMode="decimal"
              onValue={(v) => onChange({ ...p, validation: { ...p.validation, min: v } })}
            />
          </Labeled>
          <Labeled id={`${id}-max`} label={t("max")}>
            <BufferedInput
              id={`${id}-max`}
              value={p.validation.max}
              parse={numberOrNull}
              format={numberText}
              inputMode="decimal"
              onValue={(v) => onChange({ ...p, validation: { ...p.validation, max: v } })}
            />
          </Labeled>
          <label className="flex items-end gap-2 pb-2 text-body">
            <input
              type="checkbox"
              checked={p.validation.integer}
              disabled={readOnly}
              onChange={(e) =>
                onChange({ ...p, validation: { ...p.validation, integer: e.target.checked } })
              }
            />
            {t("integer")}
          </label>
        </div>
      );
    case "boolean":
      return (
        <div className={grid}>
          <Labeled id={`${id}-default`} label={t("default")}>
            <select
              id={`${id}-default`}
              value={p.default === null ? "" : String(p.default)}
              disabled={readOnly}
              onChange={(e) =>
                onChange({
                  ...p,
                  default: e.target.value === "" ? null : e.target.value === "true",
                })
              }
              className={inputClass}
            >
              <option value="">{t("noDefault")}</option>
              <option value="true">{t("yes")}</option>
              <option value="false">{t("no")}</option>
            </select>
          </Labeled>
        </div>
      );
    case "date":
      return (
        <div className={grid}>
          <Labeled id={`${id}-default`} label={t("default")}>
            <select
              id={`${id}-default`}
              value={
                p.default === null
                  ? "none"
                  : p.default.kind === "fixed"
                    ? "fixed"
                    : p.default.preset
              }
              disabled={readOnly}
              onChange={(e) => {
                const v = e.target.value;
                if (v === "none") onChange({ ...p, default: null });
                else if (v === "fixed")
                  onChange({
                    ...p,
                    default: {
                      kind: "fixed",
                      value: p.default?.kind === "fixed" ? p.default.value : "",
                    },
                  });
                else
                  onChange({
                    ...p,
                    default: { kind: "relative", preset: v as (typeof DATE_PRESETS)[number] },
                  });
              }}
              className={inputClass}
            >
              <option value="none">{t("noDefault")}</option>
              <option value="fixed">{t("fixedDate")}</option>
              {DATE_PRESETS.map((preset) => (
                <option key={preset} value={preset}>
                  {t(`presets.${preset}`)}
                </option>
              ))}
            </select>
          </Labeled>
          {p.default?.kind === "fixed" ? (
            <Labeled id={`${id}-fixed`} label={t("date")}>
              <input
                id={`${id}-fixed`}
                type="date"
                value={p.default.value}
                readOnly={readOnly}
                onChange={(e) =>
                  onChange({ ...p, default: { kind: "fixed", value: e.target.value } })
                }
                className={inputClass}
              />
            </Labeled>
          ) : null}
          <Labeled id={`${id}-min`} label={t("minDate")}>
            <input
              id={`${id}-min`}
              type="date"
              value={p.validation.min ?? ""}
              readOnly={readOnly}
              onChange={(e) =>
                onChange({
                  ...p,
                  validation: {
                    ...p.validation,
                    min: e.target.value === "" ? null : e.target.value,
                  },
                })
              }
              className={inputClass}
            />
          </Labeled>
          <Labeled id={`${id}-max`} label={t("maxDate")}>
            <input
              id={`${id}-max`}
              type="date"
              value={p.validation.max ?? ""}
              readOnly={readOnly}
              onChange={(e) =>
                onChange({
                  ...p,
                  validation: {
                    ...p.validation,
                    max: e.target.value === "" ? null : e.target.value,
                  },
                })
              }
              className={inputClass}
            />
          </Labeled>
        </div>
      );
    case "date_range": {
      const def = p.default;
      const mode = def === null ? "none" : def.kind === "fixed" ? "fixed" : def.preset;
      return (
        <div className={grid}>
          <Labeled id={`${id}-default`} label={t("default")}>
            <select
              id={`${id}-default`}
              value={mode}
              disabled={readOnly}
              onChange={(e) => {
                const v = e.target.value;
                if (v === "none") onChange({ ...p, default: null });
                else if (v === "fixed")
                  onChange({ ...p, default: { kind: "fixed", from: "", to: "" } });
                else {
                  const preset = v as (typeof RANGE_PRESETS)[number];
                  onChange({
                    ...p,
                    default: {
                      kind: "relative",
                      preset,
                      days: preset === "last_days" ? 7 : null,
                      previous: false,
                    },
                  });
                }
              }}
              className={inputClass}
            >
              <option value="none">{t("noDefault")}</option>
              <option value="fixed">{t("fixedRange")}</option>
              {RANGE_PRESETS.map((preset) => (
                <option key={preset} value={preset}>
                  {t(`presets.${preset}`)}
                </option>
              ))}
            </select>
          </Labeled>
          {def?.kind === "fixed" ? (
            <>
              <Labeled id={`${id}-from`} label={t("from")}>
                <input
                  id={`${id}-from`}
                  type="date"
                  value={def.from}
                  readOnly={readOnly}
                  onChange={(e) => onChange({ ...p, default: { ...def, from: e.target.value } })}
                  className={inputClass}
                />
              </Labeled>
              <Labeled id={`${id}-to`} label={t("to")}>
                <input
                  id={`${id}-to`}
                  type="date"
                  value={def.to}
                  readOnly={readOnly}
                  onChange={(e) => onChange({ ...p, default: { ...def, to: e.target.value } })}
                  className={inputClass}
                />
              </Labeled>
            </>
          ) : null}
          {def?.kind === "relative" ? (
            <>
              {def.preset === "last_days" ? (
                <Labeled id={`${id}-days`} label={t("days")}>
                  <BufferedInput
                    id={`${id}-days`}
                    value={def.days}
                    parse={countOrNull}
                    format={numberText}
                    inputMode="numeric"
                    onValue={(v) => onChange({ ...p, default: { ...def, days: v } })}
                  />
                </Labeled>
              ) : null}
              <label className="flex items-end gap-2 pb-2 text-body">
                <input
                  type="checkbox"
                  checked={def.previous}
                  disabled={readOnly}
                  onChange={(e) =>
                    onChange({ ...p, default: { ...def, previous: e.target.checked } })
                  }
                />
                {t("previous")}
              </label>
            </>
          ) : null}
          <Labeled id={`${id}-maxDays`} label={t("maxDays")}>
            <BufferedInput
              id={`${id}-maxDays`}
              value={p.validation.maxDays}
              parse={countOrNull}
              format={numberText}
              inputMode="numeric"
              onValue={(v) => onChange({ ...p, validation: { maxDays: v } })}
            />
          </Labeled>
          <div className="flex flex-col gap-1 @sm:col-span-2">
            <Labeled id={`${id}-column`} label={t("rangeColumn")}>
              <select
                id={`${id}-column`}
                value={p.column ?? ""}
                disabled={readOnly}
                aria-describedby={`${id}-column-hint`}
                onChange={(e) =>
                  onChange({ ...p, column: e.target.value === "" ? null : e.target.value })
                }
                className={inputClass}
              >
                <option value="">{t("rangeColumnNone")}</option>
                {rangeColumnChoices(columns, p.column).map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </Labeled>
            <p id={`${id}-column-hint`} className="text-caption text-muted-foreground">
              {t("rangeColumnHint")}
            </p>
          </div>
        </div>
      );
    }
    case "list":
      return (
        <div className={grid}>
          <Labeled id={`${id}-itemType`} label={t("itemType")}>
            <select
              id={`${id}-itemType`}
              value={p.itemType}
              disabled={readOnly}
              onChange={(e) =>
                onChange({
                  ...p,
                  itemType: e.target.value === "number" ? "number" : "text",
                  default: null,
                })
              }
              className={inputClass}
            >
              <option value="text">{t("types.text")}</option>
              <option value="number">{t("types.number")}</option>
            </select>
          </Labeled>
          <Labeled id={`${id}-default`} label={t("defaultList")}>
            <BufferedInput
              id={`${id}-default`}
              value={p.default ?? []}
              parse={(text) => parseListText(text, p.itemType)}
              format={listToText}
              onValue={(v) => onChange({ ...p, default: v.length === 0 ? null : v })}
            />
          </Labeled>
          <Labeled id={`${id}-maxItems`} label={t("maxItems")}>
            <BufferedInput
              id={`${id}-maxItems`}
              value={p.validation.maxItems}
              parse={countOrNull}
              format={numberText}
              inputMode="numeric"
              onValue={(v) => onChange({ ...p, validation: { maxItems: v } })}
            />
          </Labeled>
        </div>
      );
    case "choice":
      return (
        <div className={grid}>
          <div className="@sm:col-span-2">
            <Labeled id={`${id}-options`} label={t("options")}>
              <BufferedInput
                id={`${id}-options`}
                multiline
                value={p.options}
                parse={parseOptionsText}
                format={optionsToText}
                onValue={(options) =>
                  onChange({
                    ...p,
                    options,
                    default: options.some((o) => o.value === p.default) ? p.default : null,
                  })
                }
              />
            </Labeled>
            <p className="mt-1 text-caption text-muted-foreground">{t("optionsHint")}</p>
          </div>
          <Labeled id={`${id}-default`} label={t("default")}>
            <select
              id={`${id}-default`}
              value={p.default ?? ""}
              disabled={readOnly}
              onChange={(e) =>
                onChange({ ...p, default: e.target.value === "" ? null : e.target.value })
              }
              className={inputClass}
            >
              <option value="">{t("noDefault")}</option>
              {p.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label ?? o.value}
                </option>
              ))}
            </select>
          </Labeled>
        </div>
      );
  }
}

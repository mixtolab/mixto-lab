"use client";

import type { DatasetParameter } from "@mixto/core";
import { useTranslations } from "next-intl";
import { inputClass } from "@/components/forms/field";
import type { RunInput, RunInputs } from "@/lib/parameter-form";

/** The values the query is run with: one per declared parameter. Empty uses the default value. */
export function RunParameters({
  parameters,
  inputs,
  onChange,
}: {
  parameters: readonly DatasetParameter[];
  inputs: RunInputs;
  onChange: (inputs: RunInputs) => void;
}) {
  const t = useTranslations("datasets.run");
  if (parameters.length === 0) return null;
  const set = (name: string, value: RunInput) => onChange({ ...inputs, [name]: value });

  return (
    <fieldset className="min-w-0">
      <legend className="sr-only">{t("values")}</legend>
      <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
        {parameters.map((p) => {
          const id = `run-${p.name}`;
          const raw = inputs[p.name];
          const text = typeof raw === "string" ? raw : "";
          const range = typeof raw === "object" ? raw : { from: "", to: "" };
          const label = p.label ?? p.name;
          return (
            <div
              key={p.name}
              className={`flex flex-col gap-1 ${p.type === "date_range" ? "w-76" : "w-40"} max-sm:w-full`}
            >
              <label
                htmlFor={p.type === "date_range" ? `${id}-from` : id}
                className="truncate text-caption text-muted-foreground"
              >
                {label}
                {p.required ? ` (${t("required")})` : ""}
              </label>
              {p.type === "boolean" ? (
                <select
                  id={id}
                  value={text}
                  onChange={(e) => set(p.name, e.target.value)}
                  className={inputClass}
                >
                  <option value="">{t("useDefault")}</option>
                  <option value="true">{t("yes")}</option>
                  <option value="false">{t("no")}</option>
                </select>
              ) : p.type === "choice" ? (
                <select
                  id={id}
                  value={text}
                  onChange={(e) => set(p.name, e.target.value)}
                  className={inputClass}
                >
                  <option value="">{t("useDefault")}</option>
                  {p.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label ?? o.value}
                    </option>
                  ))}
                </select>
              ) : p.type === "date" ? (
                <input
                  id={id}
                  type="date"
                  value={text}
                  onChange={(e) => set(p.name, e.target.value)}
                  className={inputClass}
                />
              ) : p.type === "date_range" ? (
                <div className="flex gap-2">
                  <input
                    id={`${id}-from`}
                    type="date"
                    aria-label={t("from", { name: label })}
                    value={range.from}
                    onChange={(e) => set(p.name, { ...range, from: e.target.value })}
                    className={inputClass}
                  />
                  <input
                    id={`${id}-to`}
                    type="date"
                    aria-label={t("to", { name: label })}
                    value={range.to}
                    onChange={(e) => set(p.name, { ...range, to: e.target.value })}
                    className={inputClass}
                  />
                </div>
              ) : (
                <input
                  id={id}
                  value={text}
                  inputMode={p.type === "number" ? "decimal" : "text"}
                  placeholder={p.type === "list" ? t("listHint") : t("useDefault")}
                  onChange={(e) => set(p.name, e.target.value)}
                  className={inputClass}
                />
              )}
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

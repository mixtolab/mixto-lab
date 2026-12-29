"use client";

/**
 * The pieces shared by the preview of a file and that of a resource (ADR 0091): a field of the
 * options the manifest declares, and the columns with their type and the first rows. They do not
 * know which connector they are of: everything they show comes from what its manifest declares or
 * from what the connector read.
 */
import { DATASET_COLUMN_TYPES } from "@mixto/core";
import { useTranslations } from "next-intl";
import type { ChangeEvent, ReactNode } from "react";
import { describedBy, Field, inputClass } from "@/components/forms/field";
import { buttonDanger, buttonSecondary } from "@/components/state-panel";
import type { FormField } from "@/lib/connector-form";

const TYPE_LIST: readonly string[] = DATASET_COLUMN_TYPES;

/** A field of the read options, with the control that corresponds to its type. */
export function OptionField({
  field,
  value,
  disabled,
  onChange,
}: {
  field: FormField;
  value: string | boolean | undefined;
  disabled: boolean;
  onChange: (value: string | boolean) => void;
}) {
  const id = `file-field-${field.key}`;
  const common = {
    id,
    name: field.key,
    disabled,
    ...describedBy(id, undefined, field.help),
  };
  let control: ReactNode;
  if (field.kind === "boolean") {
    control = (
      <input
        {...common}
        type="checkbox"
        checked={value === true}
        onChange={(e) => onChange(e.target.checked)}
        className="size-5 self-start"
      />
    );
  } else if (field.kind === "select") {
    control = (
      <select
        {...common}
        value={String(value ?? "")}
        onChange={(e) => onChange(e.target.value)}
        className={inputClass}
      >
        {field.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  } else {
    control = (
      <input
        {...common}
        type="text"
        value={String(value ?? "")}
        onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        inputMode={field.kind === "integer" ? "numeric" : undefined}
        className={inputClass}
        {...(field.maxLength === undefined ? {} : { maxLength: field.maxLength })}
        {...(field.example === undefined ? {} : { placeholder: field.example })}
      />
    );
  }
  return (
    <Field id={id} label={field.label} hint={field.help}>
      {control}
    </Field>
  );
}

/** The value of a cell to show: the empty is said apart, and a document goes as text. */
function cellText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * The columns with the inferred type (which the person can change) and the first rows. The texts
 * are those of `files.preview`; that of "no rows" is set by whoever uses it, because it says of
 * what.
 */
/**
 * What is offered when the chosen name is already of a loaded table of the connection: the load did
 * not replace it, and the person decides whether to replace it or choose another name. The texts
 * are given by each screen. Without `onReplace` (it is not known which the table is) only changing
 * the name is left.
 */
export function TableClashActions({
  replaceText,
  renameText,
  disabled,
  onReplace,
  onRename,
}: {
  replaceText: string;
  renameText: string;
  disabled: boolean;
  onReplace: (() => void) | null;
  onRename: () => void;
}) {
  return (
    <div className="flex flex-wrap gap-3" data-testid="table-clash">
      {onReplace ? (
        <button
          type="button"
          data-testid="replace-table"
          disabled={disabled}
          onClick={onReplace}
          className={buttonDanger}
        >
          {replaceText}
        </button>
      ) : null}
      <button
        type="button"
        data-testid="rename-table"
        disabled={disabled}
        onClick={onRename}
        className={buttonSecondary}
      >
        {renameText}
      </button>
    </div>
  );
}

export function PreviewTables({
  columns,
  rows,
  typeOf,
  disabled,
  onChoose,
  noRowsText,
}: {
  columns: { name: string; type: string }[];
  rows: unknown[][];
  typeOf: (name: string) => string;
  disabled: boolean;
  onChoose: (name: string, type: string) => void;
  noRowsText: string;
}) {
  const t = useTranslations("files.preview");
  const tTypes = useTranslations("files.preview.types");
  return (
    <>
      <div className="flex min-w-0 flex-col gap-2">
        <h4 className="text-body font-emphasis">{t("columns")}</h4>
        <div className="w-full overflow-x-auto rounded-theme border" data-testid="preview-columns">
          <table className="w-full min-w-max text-left text-body">
            <thead className="bg-muted text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-emphasis">
                  {t("columnName")}
                </th>
                <th scope="col" className="px-3 py-2 font-emphasis">
                  {t("columnType")}
                </th>
              </tr>
            </thead>
            <tbody>
              {columns.map((column) => (
                <tr key={column.name} className="border-t">
                  <td className="px-3 py-2 font-mono">{column.name}</td>
                  <td className="px-3 py-2">
                    <select
                      data-testid={`type-${column.name}`}
                      value={typeOf(column.name)}
                      disabled={disabled}
                      onChange={(e) => onChoose(column.name, e.target.value)}
                      aria-label={column.name}
                      className="h-9 rounded-theme border border-input-border bg-background px-2 text-body"
                    >
                      {TYPE_LIST.map((type) => (
                        <option key={type} value={type}>
                          {tTypes(type as "text")}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-2">
        <h4 className="text-body font-emphasis">{t("sample")}</h4>
        {rows.length === 0 ? (
          <p className="text-body text-muted-foreground">{noRowsText}</p>
        ) : (
          <div className="w-full overflow-x-auto rounded-theme border" data-testid="preview-rows">
            <table className="w-full min-w-max text-left text-body">
              <thead className="bg-muted text-muted-foreground">
                <tr>
                  {columns.map((column) => (
                    <th key={column.name} scope="col" className="px-3 py-2 font-emphasis">
                      {column.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, rowIndex) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a preview row has no other identity.
                  <tr key={rowIndex} className="border-t">
                    {columns.map((column, index) => {
                      const text = cellText(row[index]);
                      return (
                        <td
                          key={column.name}
                          className={`max-w-64 truncate px-3 py-2 ${text === null ? "text-muted-foreground" : ""}`}
                        >
                          {text ?? t("empty")}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

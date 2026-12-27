"use client";

/**
 * Las piezas que comparten la vista previa de un archivo y la de un recurso (ADR 0091): un campo
 * de las opciones que declara el manifiesto, y las columnas con su tipo y las primeras filas. No
 * saben de qué conector son: todo lo que muestran sale de lo que declara su manifiesto o de lo que
 * leyó el conector.
 */
import { DATASET_COLUMN_TYPES } from "@mixto/core";
import { useTranslations } from "next-intl";
import type { ChangeEvent, ReactNode } from "react";
import { describedBy, Field, inputClass } from "@/components/forms/field";
import { buttonSecondary } from "@/components/state-panel";
import type { FormField } from "@/lib/connector-form";

const TYPE_LIST: readonly string[] = DATASET_COLUMN_TYPES;

/** Un campo de las opciones de lectura, con el control que le toca a su tipo. */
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

/** Un valor de una celda para mostrar: lo vacío se dice aparte, y un documento va como texto. */
function cellText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * Las columnas con el tipo que se infirió (que la persona puede cambiar) y las primeras filas. Los
 * textos son los de `files.preview`; el de "sin filas" lo pone quien la usa, porque dice de qué.
 */
/**
 * Lo que se ofrece cuando el nombre elegido ya es de una tabla cargada de la conexión: la carga
 * no la reemplazó, y la persona decide si la reemplaza o elige otro nombre. Los textos los da
 * cada pantalla. Sin `onReplace` (no se sabe cuál es la tabla) solo queda cambiar el nombre.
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
          className="inline-flex h-control items-center justify-center rounded-theme bg-danger px-4 text-body font-emphasis text-danger-foreground hover:opacity-90 disabled:opacity-50"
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
                  // biome-ignore lint/suspicious/noArrayIndexKey: una fila de la vista previa no tiene otra identidad.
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

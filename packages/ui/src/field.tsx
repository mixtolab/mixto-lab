"use client";

import { type ComponentProps, type ReactNode, useId } from "react";
import { inputClass, selectClass, textAreaClass } from "./classes";
import { cn } from "./cn";
import { Spinner } from "./icons";
import { SelectInput, type SelectInputProps } from "./select-input";

/** What a control needs to be tied to its label, its help and its error. */
export interface ControlProps {
  id: string;
  "aria-invalid": true | undefined;
  "aria-describedby": string | undefined;
  "aria-busy": true | undefined;
}

export interface FieldProps {
  label: string;
  hint?: string | undefined;
  /** The already translated text of the error. With it, the help stops being shown. */
  error?: string | undefined;
  /** The waiting text (for example, while the options load). */
  loadingText?: string | undefined;
  id?: string | undefined;
}

/** Label, help, error and waiting of a control. */
export function Field({
  label,
  hint,
  error,
  loadingText,
  id,
  children,
}: FieldProps & { children: (control: ControlProps) => ReactNode }) {
  const generated = useId();
  const controlId = id ?? generated;
  const note = error
    ? `${controlId}-error`
    : loadingText
      ? `${controlId}-loading`
      : hint
        ? `${controlId}-hint`
        : undefined;
  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      <label htmlFor={controlId} className="text-body font-emphasis">
        {label}
      </label>
      {children({
        id: controlId,
        "aria-invalid": error ? true : undefined,
        "aria-describedby": note,
        "aria-busy": loadingText ? true : undefined,
      })}
      {error ? (
        <p id={note} role="alert" className="text-caption text-danger">
          {error}
        </p>
      ) : loadingText ? (
        <p id={note} className="flex items-center gap-1.5 text-caption text-muted-foreground">
          <Spinner />
          {loadingText}
        </p>
      ) : hint ? (
        <p id={note} className="text-caption text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

type Own<Tag extends "input" | "textarea" | "select"> = FieldProps &
  Omit<ComponentProps<Tag>, "id" | "aria-invalid" | "aria-describedby" | "aria-busy">;

export function TextField({
  label,
  hint,
  error,
  loadingText,
  id,
  className,
  ...props
}: Own<"input">) {
  return (
    <Field {...{ label, hint, error, loadingText, id }}>
      {(control) => <input {...props} {...control} className={cn(inputClass, className)} />}
    </Field>
  );
}

export function TextArea({
  label,
  hint,
  error,
  loadingText,
  id,
  className,
  ...props
}: Own<"textarea">) {
  return (
    <Field {...{ label, hint, error, loadingText, id }}>
      {(control) => <textarea {...props} {...control} className={cn(textAreaClass, className)} />}
    </Field>
  );
}

/**
 * The picker is our own (`SelectInput`, ADR 0292): it looks like the app in all browsers, and the
 * browser's `<select>` stays hidden below for the form. While loading it is disabled.
 */
export function Select({
  label,
  hint,
  error,
  loadingText,
  id,
  className,
  disabled,
  ...props
}: FieldProps & Omit<SelectInputProps, "id" | "aria-invalid" | "aria-describedby" | "aria-busy">) {
  return (
    <Field {...{ label, hint, error, loadingText, id }}>
      {(control) => (
        <SelectInput
          {...props}
          {...control}
          disabled={disabled || Boolean(loadingText)}
          className={cn(selectClass, className)}
        />
      )}
    </Field>
  );
}

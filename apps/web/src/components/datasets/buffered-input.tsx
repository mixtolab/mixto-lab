"use client";

import { type ChangeEvent, useEffect, useState } from "react";
import { inputClass } from "@/components/forms/field";

/**
 * A field that keeps what the person types as is while the underlying value (a number, a list) only
 * changes when the text can be read. That way typing `-` or `1.` does not erase the field. If the
 * value changes from outside, the text is brought up to date.
 *
 * If there is something typed and nothing of it could be read (a number with a decimal comma, for
 * example), the field is marked as invalid: what was typed is not lost in silence.
 */
export function BufferedInput<T>({
  id,
  value,
  parse,
  format,
  onValue,
  multiline = false,
  rows = 3,
  inputMode,
  invalid = false,
}: {
  id: string;
  value: T;
  parse: (text: string) => T;
  format: (value: T) => string;
  onValue: (value: T) => void;
  multiline?: boolean;
  rows?: number;
  inputMode?: "decimal" | "numeric" | "text";
  invalid?: boolean;
}) {
  const [text, setText] = useState(() => format(value));
  // biome-ignore lint/correctness/useExhaustiveDependencies: only react to `value`, not to each keystroke
  useEffect(() => {
    if (JSON.stringify(parse(text)) !== JSON.stringify(value)) setText(format(value));
  }, [value]);
  const rejected = invalid || (text.trim() !== "" && format(parse(text)) === "");
  const change = (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setText(event.target.value);
    onValue(parse(event.target.value));
  };
  return multiline ? (
    <textarea
      id={id}
      rows={rows}
      value={text}
      onChange={change}
      aria-invalid={rejected || undefined}
      className={`${inputClass} h-auto py-2 font-mono`}
    />
  ) : (
    <input
      id={id}
      value={text}
      onChange={change}
      inputMode={inputMode}
      aria-invalid={rejected || undefined}
      className={inputClass}
    />
  );
}

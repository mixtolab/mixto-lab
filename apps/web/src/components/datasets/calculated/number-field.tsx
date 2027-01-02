"use client";

/** A number inside a sentence, as it is written where the person lives. */
import { type KeyboardEvent, useState } from "react";
import { readNumber, writeNumber } from "@/lib/calculated-column/numbers";

export const fieldClass =
  "h-control rounded-theme border bg-surface px-2 text-support text-surface-foreground md:h-8";

/** As wide as what is written in it, between the one of a couple of letters and the one of a short name. */
export const widthOf = (text: string, least: number, most = 24) => ({
  width: `calc(${Math.min(most, Math.max(least, text.length + 1))}ch + 1.25rem)`,
});

export function NumberField({
  locale,
  label,
  value,
  onChange,
  onEnter,
  focused = false,
}: {
  /** How numbers are written in the table. */
  locale: string;
  label: string;
  /** As a formula keeps it; `null`: there is none. */
  value: string | null;
  onChange: (value: string | null) => void;
  onEnter?: () => void;
  focused?: boolean;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  // What is being typed stays as it is typed («13,») while it says the same.
  const own = typed !== null && readNumber(typed, locale) === value;
  const text = own ? typed : value === null ? "" : writeNumber(value, locale);
  return (
    <input
      aria-label={label}
      inputMode="decimal"
      autoComplete="off"
      // biome-ignore lint/a11y/noAutofocus: it is opened to write in it
      autoFocus={focused}
      aria-invalid={text.trim() !== "" && readNumber(text, locale) === null}
      className={`${fieldClass} numeric aria-invalid:border-danger`}
      style={widthOf(text, 4)}
      value={text}
      onChange={({ target }) => {
        setTyped(target.value);
        onChange(readNumber(target.value, locale));
      }}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key === "Enter") onEnter?.();
      }}
    />
  );
}

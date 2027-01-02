"use client";

import type { ReactNode } from "react";

/** The options of a view, together in a single piece. */
export function Segmented<Value extends string>({
  label,
  options,
  value,
  onChange,
  wide = false,
}: {
  label: string;
  options: readonly {
    readonly value: Value;
    readonly label: string;
    readonly icon?: ReactNode;
    /** The language the label is written in, if it is not that of the screen. */
    readonly lang?: string;
  }[];
  value: Value;
  onChange: (value: Value) => void;
  /**
   * It takes the whole width, with its options sharing it: each one gets what its name needs, and the
   * ones that do not fit, in a language with longer names, go on another line.
   */
  wide?: boolean;
}) {
  return (
    <fieldset
      className={`${wide ? "flex w-full flex-wrap" : "inline-flex shrink-0"} gap-0.5 rounded-theme bg-muted p-0.5`}
    >
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          lang={option.lang}
          className={`${wide ? "flex-auto whitespace-nowrap" : ""} h-control rounded-theme px-2.5 text-caption font-emphasis motion-colors md:h-7 ${
            value === option.value
              ? "bg-surface text-surface-foreground shadow-raised"
              : "text-muted-foreground enabled:hover:text-foreground"
          } disabled:opacity-50`}
          onClick={() => onChange(option.value)}
        >
          {option.icon ? (
            <span className="inline-flex items-center gap-1.5">
              {option.icon}
              {option.label}
            </span>
          ) : (
            option.label
          )}
        </button>
      ))}
    </fieldset>
  );
}

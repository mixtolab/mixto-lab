"use client";

import { useSlidingMark } from "@/components/tabs";

/** The options of a view, together in a single piece. */
export function Segmented<Value extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { readonly value: Value; readonly label: string }[];
  value: Value;
  onChange: (value: Value) => void;
}) {
  const rail = useSlidingMark<HTMLFieldSetElement>(value);
  return (
    <fieldset
      ref={rail}
      className="isolate inline-flex shrink-0 gap-0.5 rounded-theme bg-muted p-0.5"
    >
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          className={`relative h-control rounded-theme px-2.5 text-caption font-emphasis motion-colors md:h-7 ${
            value === option.value
              ? "text-surface-foreground before:absolute before:inset-0 before:-z-10 before:rounded-theme before:bg-surface before:shadow-raised"
              : "text-muted-foreground hover:text-foreground"
          }`}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}

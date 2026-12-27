"use client";

/** Las opciones de una vista, juntas en una sola pieza (como los selectores de GR8). */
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
  return (
    <fieldset className="inline-flex shrink-0 gap-0.5 rounded-theme bg-muted p-0.5">
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          className={`h-control rounded-theme px-2.5 text-caption font-emphasis md:h-7 ${
            value === option.value
              ? "bg-surface text-surface-foreground shadow-raised"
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

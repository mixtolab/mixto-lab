"use client";

import type { WrittenNumbers } from "@mixto/core/format";
/**
 * The controls of the panel of a widget (ADR 0329). Which one goes with each option comes from its
 * schema: a switch, some options together, a list, a number, a text or the colors of the theme.
 */
import { Switch, textAreaClass } from "@mixto/ui";
import type { PanelValueControl } from "@mixto/widgets";
import { ACCENTS, TONES } from "@mixto/widgets-kit/choices";
import { TONE_FILLS } from "@mixto/widgets-kit/legend";
import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useId, useState } from "react";
import { inputClass } from "@/components/forms/classes";
import { Segmented } from "@/components/workbench/segmented";
import type { LocalizedName } from "@/lib/page-editor/model";

export type Local = (text: LocalizedName) => string;

/** So few options, and so short, that they are seen better together than inside a list. */
const TOGETHER = { options: 3, characters: 10 };

/** The values of a closed list with the name each one is read by. */
export function choiceOptions(
  control: Extract<PanelValueControl, { kind: "choice" }>,
  nameOf: (value: string) => string,
  automatic: string,
): readonly { readonly value: string; readonly label: string }[] {
  return [
    ...(control.nullable ? [{ value: "", label: automatic }] : []),
    ...control.values.map((one) => ({ value: one, label: nameOf(one) })),
  ];
}

/** Whether they are drawn as buttons, one beside the other: they need the whole width. */
export const areTogether = (options: readonly { readonly label: string }[]): boolean =>
  options.length <= TOGETHER.options &&
  options.every(({ label }) => label.length <= TOGETHER.characters);

/** Two fields go side by side here: with less air inside, a date and a common name fit whole. */
const fieldClass = `${inputClass} px-2!`;
/** A name as long as this one is cut beside its label: it takes the whole width, under it. */
const BESIDE_LETTERS = 20;
/** A whole number with so few values is chosen, not written. */
const FEW_VALUES = 11;

/** One value: its name beside it where there is width for the two, and over it where there is not. */
export function PanelField({
  label,
  htmlFor,
  hint,
  hintId,
  over = false,
  children,
}: {
  label: string;
  htmlFor?: string | undefined;
  hint?: string | null | undefined;
  hintId?: string | undefined;
  /** What is written or chosen needs the whole width. */
  over?: boolean | undefined;
  children: ReactNode;
}) {
  return (
    <div className="@container/field flex min-w-0 flex-col gap-1">
      <div
        className={`flex min-w-0 flex-col gap-1 ${over ? "" : "@3xs/field:grid @3xs/field:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @3xs/field:items-center @3xs/field:gap-2"}`}
      >
        {htmlFor === undefined ? (
          <span className="text-caption text-muted-foreground">{label}</span>
        ) : (
          <label htmlFor={htmlFor} className="text-caption text-muted-foreground">
            {label}
          </label>
        )}
        {children}
      </div>
      {hint ? (
        <span id={hintId} className="text-caption text-danger">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

export function PanelSwitch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Switch
      label={label}
      checked={checked}
      className="[&>label]:flex-row-reverse [&>label]:justify-between md:[&>label]:min-h-6.5"
      onChange={(event) => onChange(event.target.checked)}
    />
  );
}

/** Which ones of some values there are: one box for each, in their order (ADR 0466). */
export function PanelPicks({
  label,
  values,
  chosen,
  minimum,
  maximum,
  names,
  onChange,
}: {
  label: string;
  values: readonly string[];
  chosen: readonly string[];
  minimum: number;
  maximum: number | null;
  names: (value: string) => string;
  onChange: (chosen: string[]) => void;
}) {
  const t = useTranslations("pages.panel");
  const hint = useId();
  const atLeast = chosen.length <= minimum;
  const full = maximum !== null && chosen.length >= maximum;
  return (
    <fieldset className="@container/field flex min-w-0 flex-col" aria-describedby={hint}>
      <legend className="mb-1 text-caption text-muted-foreground">{label}</legend>
      <div className="grid gap-x-3 @3xs/field:grid-cols-2">
        {values.map((value) => {
          const on = chosen.includes(value);
          return (
            <label
              key={value}
              className="flex min-h-6.5 min-w-0 items-center gap-2 max-md:min-h-touch"
            >
              <input
                type="checkbox"
                className="size-4 shrink-0 max-md:size-5"
                checked={on}
                disabled={on ? atLeast : full}
                onChange={(event) =>
                  onChange(
                    values.filter((one) =>
                      one === value ? event.target.checked : chosen.includes(one),
                    ),
                  )
                }
              />
              <span className="min-w-0 break-words">{names(value)}</span>
            </label>
          );
        })}
      </div>
      <p id={hint} className="text-caption text-muted-foreground empty:hidden">
        {atLeast && minimum > 0 ? t("atLeast", { count: minimum }) : null}
      </p>
    </fieldset>
  );
}

export function PanelSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly { readonly value: string; readonly label: string }[];
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <PanelField
      label={label}
      htmlFor={id}
      over={options.some((option) => option.label.length > BESIDE_LETTERS)}
    >
      <select
        id={id}
        className={fieldClass}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </PanelField>
  );
}

export function PanelText({
  label,
  value,
  placeholder,
  maximum,
  type = "text",
  multiline = false,
  onChange,
}: {
  label: string;
  value: string;
  placeholder?: string | undefined;
  maximum?: number | null | undefined;
  type?: "text" | "date";
  /** A box of several lines: one of a single line would join them on the first key. */
  multiline?: boolean | undefined;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <PanelField label={label} htmlFor={id} over={multiline}>
      {multiline ? (
        <textarea
          id={id}
          rows={4}
          className={`${textAreaClass} resize-y px-2!`}
          value={value}
          placeholder={placeholder}
          maxLength={maximum ?? undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <input
          id={id}
          type={type}
          className={fieldClass}
          value={value}
          placeholder={placeholder}
          maxLength={maximum ?? undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </PanelField>
  );
}

/** A number as the workspace writes them (ADR 0229). What cannot be read yet is not kept. */
export function PanelNumber({
  label,
  value,
  control,
  placeholder,
  numbers,
  onChange,
}: {
  label: string;
  value: number | null;
  placeholder?: string | undefined;
  control: Extract<PanelValueControl, { kind: "number" }>;
  numbers: WrittenNumbers;
  onChange: (value: number | null) => void;
}) {
  const t = useTranslations("pages.gallery");
  const id = useId();
  const write = (one: number | null) =>
    one === null ? "" : String(one).replace(".", numbers.decimal);
  const [text, setText] = useState(() => write(value));
  // What it is worth can change from outside (undoing): then it is written again.
  const [kept, setKept] = useState(value);
  if (value !== kept) {
    setKept(value);
    setText(write(value));
  }
  const read = (written: string): number | null | undefined => {
    if (written.trim() === "") return null;
    const found = numbers.read(written);
    if (found === null || (control.integer && !Number.isInteger(found))) return undefined;
    if (control.minimum !== null && found < control.minimum) return undefined;
    if (control.above !== undefined && found <= control.above) return undefined;
    if (control.maximum !== null && found > control.maximum) return undefined;
    return found;
  };
  const unreadable = read(text) === undefined;
  return (
    <PanelField
      label={label}
      htmlFor={id}
      hintId={`${id}-hint`}
      hint={unreadable ? t("numberExample", { example: numbers.example }) : null}
    >
      <input
        id={id}
        className={fieldClass}
        inputMode="decimal"
        value={text}
        placeholder={placeholder}
        aria-invalid={unreadable}
        aria-describedby={unreadable ? `${id}-hint` : undefined}
        onChange={(event) => {
          setText(event.target.value);
          const found = read(event.target.value);
          if (found === undefined) return;
          setKept(found);
          onChange(found);
        }}
      />
    </PanelField>
  );
}

/** The colors of the theme, and not any other: they change with it and with dark mode. */
function PanelColors({
  label,
  value,
  values,
  own,
  names,
  onChange,
}: {
  label: string;
  value: string;
  values: readonly string[];
  /** The one it has if none is chosen: that of its place, or a gray (`null`). */
  own: number | null;
  names: (value: string) => string;
  onChange: (value: string) => void;
}) {
  const offered = TONES.filter((tone) => values.includes(tone));
  const asked = offered.find((tone) => tone === value);
  const chosen = asked ?? (own === null ? AUTOMATIC : ACCENTS[own % ACCENTS.length]);
  const colors: readonly { readonly name: string; readonly fill: string }[] = [
    ...(own === null ? [{ name: AUTOMATIC, fill: "bg-chart-guide" }] : []),
    ...offered.map((name) => ({ name, fill: TONE_FILLS[name] })),
  ];
  return (
    <fieldset className="flex min-w-0 flex-col gap-1">
      <legend className="mb-1 text-caption text-muted-foreground">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {colors.map(({ name: accent, fill }) => (
          <button
            key={accent}
            type="button"
            aria-label={names(accent)}
            aria-pressed={accent === chosen}
            title={names(accent)}
            className={`inline-flex size-6 items-center justify-center rounded-pill max-md:size-9 ${fill} ${
              accent === chosen
                ? "outline-2 outline-offset-2 outline-foreground"
                : "hover:outline-1 hover:outline-offset-2 hover:outline-input-border"
            }`}
            onClick={() => onChange(accent)}
          >
            {accent === chosen ? <Check aria-hidden className="size-4 text-background" /> : null}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/** The value of a color nobody chose. */
const AUTOMATIC = "auto";

export const isPalette = (values: readonly string[]): boolean =>
  values.length > 1 &&
  values.every((value) => value === AUTOMATIC || TONES.some((tone) => tone === value));

/** The control of one value of the options. */
export function PanelValue({
  label,
  control,
  value,
  valueLabels,
  place = 0,
  placeholder,
  multiline,
  numbers,
  local,
  onChange,
}: {
  label: string;
  control: PanelValueControl;
  value: unknown;
  valueLabels: Readonly<Record<string, LocalizedName>>;
  /** Its place in the list it belongs to: from there comes the color nobody chose; `null`, a gray. */
  place?: number | null;
  placeholder?: string | undefined;
  /** Only of a text. */
  multiline?: boolean | undefined;
  numbers: WrittenNumbers;
  local: Local;
  onChange: (value: unknown) => void;
}) {
  const t = useTranslations("pages.panel");
  if (control.kind === "boolean") {
    return <PanelSwitch label={label} checked={value === true} onChange={onChange} />;
  }
  if (control.kind === "text") {
    return (
      <PanelText
        label={label}
        value={typeof value === "string" ? value : ""}
        placeholder={placeholder}
        maximum={control.maximum}
        multiline={multiline}
        onChange={onChange}
      />
    );
  }
  if (control.kind === "number") {
    const { minimum, maximum } = control;
    const number = typeof value === "number" ? value : null;
    const few = minimum !== null && maximum !== null && maximum - minimum < FEW_VALUES;
    if (!control.integer || !few) {
      return (
        <PanelNumber
          label={label}
          value={number}
          placeholder={control.nullable ? t("automatic") : undefined}
          control={control}
          numbers={numbers}
          onChange={(next) => {
            if (next !== null || control.nullable) onChange(next);
          }}
        />
      );
    }
    const values = Array.from({ length: maximum - minimum + 1 }, (_, i) => String(minimum + i));
    return (
      <PanelSelect
        label={label}
        value={number === null ? "" : String(number)}
        options={[
          ...(control.nullable ? [{ value: "", label: t("automatic") }] : []),
          ...values.map((one) => ({ value: one, label: one })),
        ]}
        onChange={(next) => onChange(next === "" ? null : Number(next))}
      />
    );
  }
  const nameOf = (one: string) => {
    const name = valueLabels[one];
    return name ? local(name) : one;
  };
  const chosen = typeof value === "string" ? value : (control.fallback ?? "");
  if (isPalette(control.values)) {
    return (
      <PanelColors
        label={label}
        value={chosen}
        values={control.values}
        own={place}
        names={nameOf}
        onChange={onChange}
      />
    );
  }
  const options = choiceOptions(control, nameOf, placeholder ?? t("automatic"));
  const choose = (next: string) => onChange(next === "" ? null : next);
  if (areTogether(options)) {
    return (
      <PanelField label={label}>
        <Segmented wide label={label} options={options} value={chosen} onChange={choose} />
      </PanelField>
    );
  }
  return <PanelSelect label={label} value={chosen} options={options} onChange={choose} />;
}

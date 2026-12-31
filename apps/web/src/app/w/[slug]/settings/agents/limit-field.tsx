"use client";

import { inputClass } from "@mixto/ui";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import type { FormState } from "../actions";

/**
 * A number of a sentence that is changed in its place (ADR 0318). It is saved with Enter or on
 * leaving, and Escape leaves it as it was. Empty is the factory value.
 */
export function LimitField({
  what,
  value,
  shown,
  hint,
  save,
}: {
  what: string;
  /** Null: the factory value. */
  value: number | null;
  shown: string;
  hint: string;
  save: (value: string) => Promise<FormState>;
}) {
  const t = useTranslations("settings.agents.table");
  const te = useTranslations("forms.errors");
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<"invalid" | "unexpected" | null>(null);
  const [pending, startTransition] = useTransition();
  const button = useRef<HTMLButtonElement>(null);
  const goingBack = useRef(false);
  const before = value === null ? "" : String(value);

  // Once the button is drawn, whenever that is: a frame may come before it.
  useEffect(() => {
    if (editing || !goingBack.current) return;
    goingBack.current = false;
    button.current?.focus();
  }, [editing]);

  const close = (back: boolean) => {
    goingBack.current = back;
    setEditing(false);
    setError(null);
  };
  const commit = (text: string, back: boolean) => {
    if (pending) return;
    if (text.trim() === before) return close(back);
    startTransition(async () => {
      const { saved, errors } = await save(text);
      if (saved) close(back);
      else setError(errors.form ? "unexpected" : "invalid");
    });
  };

  if (!editing) {
    return (
      <button
        ref={button}
        type="button"
        aria-label={t("change", { what, value: shown })}
        onClick={() => setEditing(true)}
        className="numeric cursor-pointer font-emphasis text-foreground underline decoration-input-border underline-offset-4 max-md:py-2"
      >
        {shown}
      </button>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2">
      <input
        aria-label={what}
        aria-describedby={id}
        aria-invalid={error ? true : undefined}
        // biome-ignore lint/a11y/noAutofocus: it takes the place of the button that was just pressed
        autoFocus
        type="text"
        inputMode="numeric"
        autoComplete="off"
        readOnly={pending}
        defaultValue={before}
        placeholder={shown}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={(event) => commit(event.currentTarget.value, false)}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit(event.currentTarget.value, true);
          if (event.key === "Escape") close(true);
        }}
        className={`${inputClass} numeric max-w-24`}
      />
      <span
        id={id}
        role={error ? "alert" : undefined}
        className={error ? "text-danger" : undefined}
      >
        {error ? `${te(error)} ` : ""}
        {hint}
      </span>
    </span>
  );
}

"use client";

import { useTranslations } from "next-intl";
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonSecondary } from "@/components/state-panel";

/** How many lines a text has, without counting the line break a file usually ends with. */
export function lineCount(text: string): number {
  if (text === "") return 0;
  return text.replace(/(\r\n|\r|\n)$/, "").split(/\r\n|\r|\n/).length;
}

/**
 * A secret of several lines, such as a key or the file of a service account. A text box cannot be
 * masked like a password, so at first there is no box: the field says whether there is something
 * typed and how many lines it has, and the value lives only in the form memory, in no control of
 * the page. It is loaded from a file without being shown, or typed in a box the person opens on
 * demand and closes again. It closes on its own when the field is disabled: on testing, on saving
 * or on asking to remove what is saved.
 *
 * The `id` is carried by what is in view (the notice or the box), so that the field label names it
 * in both cases. Each button also says, for a screen reader, which field it is for: a connector may
 * ask for more than one secret like this.
 */
export function SecretArea({
  id,
  label,
  value,
  onChange,
  disabled,
  maxLength,
  describedBy,
  invalid,
}: {
  id: string;
  /** The field label, already in the person's language. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  /**
   * The length the server accepts. A longer file is not loaded. What is typed by hand is not cut:
   * if it goes past the length, the server rejects it and the field says so.
   */
  maxLength: number | undefined;
  /** The ids of the field's help and error. */
  describedBy: string | undefined;
  invalid: boolean;
}) {
  const t = useTranslations("connections.form.secretArea");
  const [shown, setShown] = useState(false);
  const [fileProblem, setFileProblem] = useState<"tooLong" | "unreadable" | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);

  // Disabled, it is hidden again (and stays hidden when enabled again).
  if (disabled && shown) setShown(false);

  // On opening it, one types straight away.
  useEffect(() => {
    if (shown) area.current?.focus();
  }, [shown]);

  const load = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const chosen = input.files?.[0];
    try {
      if (!chosen) return;
      // In the file, each unit of text takes at most 3 bytes: one heavier than that is surely
      // longer than what is accepted, and is not read.
      if (maxLength !== undefined && chosen.size > maxLength * 3) {
        setFileProblem("tooLong");
        return;
      }
      const text = await chosen.text();
      if (maxLength !== undefined && text.length > maxLength) {
        setFileProblem("tooLong");
        return;
      }
      setFileProblem(null);
      // What is loaded from a file is not shown, even if the box was open: it closes.
      setShown(false);
      onChange(text);
    } catch {
      setFileProblem("unreadable");
    } finally {
      // The page does not keep the file, and the same file can be chosen again.
      input.value = "";
    }
  };

  const lines = lineCount(value);
  return (
    <div className="flex flex-col gap-2">
      {shown ? (
        <textarea
          ref={area}
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          rows={6}
          autoComplete="off"
          spellCheck={false}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          className={`${inputClass} h-auto py-2 font-mono`}
        />
      ) : (
        <output
          id={id}
          aria-describedby={describedBy}
          className="rounded-theme border border-dashed px-3 py-2 text-body text-muted-foreground"
        >
          {lines === 0 ? t("empty") : t("hidden", { count: lines })}
        </output>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={() => file.current?.click()}
          className={buttonSecondary}
        >
          {t("load")}
          <span className="sr-only">{` (${label})`}</span>
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-expanded={shown}
          aria-controls={id}
          onClick={() => setShown((now) => !now)}
          className={buttonSecondary}
        >
          {shown ? t("hide") : t("show")}
          <span className="sr-only">{` (${label})`}</span>
        </button>
        {value === "" ? null : (
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              setFileProblem(null);
              onChange("");
            }}
            className={buttonSecondary}
          >
            {t("discard")}
            <span className="sr-only">{` (${label})`}</span>
          </button>
        )}
      </div>
      {/* Without a name: if the browser submitted the form on its own, it would not carry it. */}
      <input ref={file} type="file" hidden onChange={(event) => void load(event)} />
      {fileProblem ? (
        <p role="alert" className="text-caption text-danger">
          {t(fileProblem)}
        </p>
      ) : null}
    </div>
  );
}

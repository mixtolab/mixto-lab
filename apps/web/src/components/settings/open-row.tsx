"use client";

import { buttonClass } from "@mixto/ui";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { SettingsLine } from "./section";

/**
 * A row of Settings that is changed in place: its button opens the form below the same row, and the
 * rest of the screen stays where it was. While it is open the button closes it without saving.
 */
export function OpenRow({
  icon,
  name,
  value,
  note,
  label,
  open,
  onOpenChange,
  children,
}: {
  icon?: ReactNode;
  name: ReactNode;
  value?: ReactNode;
  /** What goes beside the button, in view also while the row is closed. */
  note?: ReactNode;
  /** What the button says; without it, «Cambiar». */
  label?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const t = useTranslations("settings");
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const before = useRef(open);
  // On opening, to the first thing to fill; on closing, back to the button that opened it.
  useEffect(() => {
    if (before.current === open) return;
    before.current = open;
    if (open) form.current?.querySelector<HTMLElement>("input, select, button")?.focus();
    else toggle.current?.focus();
  }, [open]);
  return (
    <li>
      <SettingsLine
        icon={icon}
        name={name}
        nameId={`${id}-name`}
        action={
          <span className="flex shrink-0 items-center gap-3">
            {note}
            <button
              ref={toggle}
              id={`${id}-toggle`}
              type="button"
              aria-expanded={open}
              aria-controls={open ? `${id}-form` : undefined}
              aria-labelledby={`${id}-toggle ${id}-name`}
              onClick={() => onOpenChange(!open)}
              className={`${buttonClass("secondary", "small")} max-md:h-touch`}
            >
              {open ? t("close") : (label ?? t("change"))}
            </button>
          </span>
        }
      >
        {value}
      </SettingsLine>
      {open ? (
        <div
          ref={form}
          id={`${id}-form`}
          className={`px-3 pt-1 pb-4 ${icon ? "@lg:pl-13" : "@lg:pl-4"}`}
        >
          {children}
        </div>
      ) : null}
    </li>
  );
}

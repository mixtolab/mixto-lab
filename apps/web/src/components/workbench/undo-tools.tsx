"use client";

/** Undoing and doing again what is being worked on: its two buttons and its keys. */
import { iconButtonClass } from "@mixto/ui";
import { Redo2, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect } from "react";

/** `null`: there is nothing to undo, or to do again. */
type Step = (() => void) | null;

export function UndoTools({ onUndo, onRedo }: { onUndo: Step; onRedo: Step }) {
  const t = useTranslations("pages.editor");
  return (
    <span className="flex">
      {(
        [
          ["undo", Undo2, onUndo],
          ["redo", Redo2, onRedo],
        ] as const
      ).map(([name, Icon, act]) => (
        <button
          key={name}
          type="button"
          aria-label={t(name)}
          title={t(name)}
          className={iconButtonClass("ghost")}
          disabled={act === null}
          onClick={act ?? undefined}
        >
          <Icon aria-hidden className="size-4" />
        </button>
      ))}
    </span>
  );
}

/** Where one types: there the keys to undo are those of the field itself. */
function writesText(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) return !["checkbox", "radio"].includes(target.type);
  return target instanceof HTMLTextAreaElement || target.isContentEditable;
}

/** The same keys as anywhere. In a text field and in the code, theirs: they undo what was typed there. */
export function useUndoKeys(onUndo: Step, onRedo: Step): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "z" || !(event.metaKey || event.ctrlKey) || event.altKey) {
        return;
      }
      if (event.defaultPrevented || writesText(event.target)) return;
      event.preventDefault();
      (event.shiftKey ? onRedo : onUndo)?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onUndo, onRedo]);
}

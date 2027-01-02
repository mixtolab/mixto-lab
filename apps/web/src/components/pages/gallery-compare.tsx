"use client";

/**
 * Charts drawn with the same data, to choose one by seeing it (ADR 0375). No type is named: every
 * one whose columns the data can propose is drawn, each when it comes into view.
 */
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import type { WidgetChoice } from "@/lib/page-editor/insert-widget";
import type { EditorWidgetType } from "@/lib/page-editor/model";

export interface DrawnOption {
  readonly type: EditorWidgetType;
  readonly name: string;
  readonly choice: WidgetChoice;
}

export function GalleryCompare({
  options,
  preview,
  onChoose,
  focusOn,
  onFocused,
}: {
  options: readonly DrawnOption[];
  preview: (type: EditorWidgetType, choice: WidgetChoice, label: string) => ReactNode;
  onChoose: (type: EditorWidgetType) => void;
  /** The type one comes back from: the focus returns to its button. */
  focusOn: string | null;
  onFocused: () => void;
}) {
  const t = useTranslations("pages.gallery");
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    if (focusOn === null) return;
    buttons.current.get(focusOn)?.focus();
    onFocused();
  }, [focusOn, onFocused]);
  return (
    <ul className="flex flex-col gap-4">
      {options.map(({ type, name, choice }) => (
        <li key={type.type} className="flex flex-col gap-2 border-t pt-3">
          <WhenSeen>{preview(type, choice, name)}</WhenSeen>
          <button
            ref={(element) => {
              if (element) buttons.current.set(type.type, element);
              else buttons.current.delete(type.type);
            }}
            type="button"
            className={`self-start ${buttonSecondary}`}
            onClick={() => onChoose(type)}
          >
            <span className="min-w-0 truncate">{t("choose", { name })}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * Its content once it has been in view: each drawing runs its queries, and those further down are
 * not asked for until someone goes there. The room is kept before, or all would be in view at once.
 */
function WhenSeen({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = box.current;
    if (seen || element === null) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [seen]);
  return (
    <div ref={box} className="min-h-64">
      {seen ? children : null}
    </div>
  );
}

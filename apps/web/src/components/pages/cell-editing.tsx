"use client";

/**
 * What the page editor puts on the cell of a widget (ADR 0329): how it marks it and the way to
 * choose it without a pointer. It is here, and not in the cell, so that the viewer of a published
 * page does not download what only the editor shows.
 */
import { useTranslations } from "next-intl";
import type { CellEditing } from "@/components/viewer/widget-cell";
import type { ViewWidget } from "@/lib/viewer/model";

/**
 * The mark of what is chosen, and that of what would be on clicking. It goes outside the cell, so
 * nothing moves; of a container and what it holds, only the one under the pointer.
 */
const SELECTED_CLASS = "outline-2 outline-offset-2 outline-primary";
const SELECTABLE_CLASS =
  "cursor-pointer [&:hover:not(:has([data-mx-cell]:hover))]:outline-1 [&:hover:not(:has([data-mx-cell]:hover))]:outline-offset-2 [&:hover:not(:has([data-mx-cell]:hover))]:outline-primary";

/** The way in for whoever does not use a pointer; with one, the whole cell is clicked. */
function SelectButton({
  widget,
  selected,
  onSelect,
}: {
  widget: ViewWidget;
  selected: boolean;
  onSelect: (widget: string) => void;
}) {
  const t = useTranslations("viewer");
  return (
    <button
      type="button"
      data-mx-select=""
      aria-pressed={selected}
      className="sr-only focus-visible:not-sr-only focus-visible:absolute focus-visible:top-1 focus-visible:right-1 focus-visible:layer-popover focus-visible:rounded-theme focus-visible:bg-primary focus-visible:px-3 focus-visible:py-2 focus-visible:text-caption focus-visible:text-primary-foreground"
      onClick={() => onSelect(widget.id)}
    >
      {widget.title === null ? t("configureUntitled") : t("configure", { name: widget.title })}
    </button>
  );
}

export const cellEditing = (
  widget: ViewWidget,
  selected: boolean,
  onSelect: (widget: string) => void,
): CellEditing => ({
  className: `relative scroll-mt-20 ${selected ? SELECTED_CLASS : SELECTABLE_CLASS}`,
  control: <SelectButton widget={widget} selected={selected} onSelect={onSelect} />,
});

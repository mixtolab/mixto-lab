"use client";

/**
 * What the page editor puts on the cell of a widget (ADR 0329): how it marks it, the way to choose
 * it without a pointer and, once chosen, the handles that move and resize it (ADR 0352). It is
 * here, and not in the cell, so that the viewer of a published page does not download what only the
 * editor shows.
 */
import { Move, MoveDiagonal2 } from "lucide-react";
import { useTranslations } from "next-intl";
import type { PointerEvent as Pressed, ReactNode } from "react";
import type { CellEditing } from "@/components/viewer/widget-cell";
import type { Arrangement } from "@/lib/page-editor/arrange";
import { dragged, keyed } from "@/lib/page-editor/handles";
import type { ViewWidget } from "@/lib/viewer/model";

export type Arrange = (widget: string, asked: Arrangement) => void;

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

/** Under the top bar, and under the settings that come up from below on a phone. */
const HANDLE_CLASS =
  "absolute layer-sticky flex size-7 touch-none items-center justify-center rounded-theme border bg-primary text-primary-foreground shadow-raised";

/** A button that is dragged with the pointer or pushed with the arrows. */
function Handle({
  kind,
  label,
  className,
  onArrange,
  children,
}: {
  kind: Arrangement["kind"];
  label: string;
  className: string;
  onArrange: (asked: Arrangement) => void;
  children: ReactNode;
}) {
  const press = (event: Pressed<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    const handle = event.currentTarget;
    const cell = handle.closest<HTMLElement>("[data-mx-cell]");
    const grid = cell?.closest<HTMLElement>("[data-mx-grid]");
    if (!cell || !grid) return;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    dragged(kind, { event: event.nativeEvent, handle, cell, grid }, onArrange);
  };
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-mx-handle={kind}
      className={`${HANDLE_CLASS} ${className}`}
      onPointerDown={press}
      onKeyDown={(event) => {
        const asked = keyed(kind, event.key);
        if (asked === null || event.altKey || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        onArrange(asked);
      }}
    >
      {children}
    </button>
  );
}

function Handles({ widget, onArrange }: { widget: ViewWidget; onArrange: Arrange }) {
  const t = useTranslations("pages.arrange");
  const name = widget.title ?? t("untitled");
  // Only a card and a container take the rows they are given (as in the settings of the widget).
  const tall = widget.frame === "card" || widget.frame === "plain";
  const arrange = (asked: Arrangement) =>
    onArrange(widget.id, asked.kind === "resize" && !tall ? { ...asked, dh: 0 } : asked);
  return (
    <>
      <Handle
        kind="move"
        label={t("move", { name })}
        className="-top-3 -left-3 cursor-move"
        onArrange={arrange}
      >
        <Move aria-hidden className="size-4" />
      </Handle>
      {/* A control measures what its chip measures: it has no size to choose. */}
      {widget.frame === "bare" ? null : (
        <Handle
          kind="resize"
          label={t("resize", { name })}
          className="-right-3 -bottom-3 cursor-nwse-resize"
          onArrange={arrange}
        >
          <MoveDiagonal2 aria-hidden className="size-4 -scale-x-100" />
        </Handle>
      )}
    </>
  );
}

export const cellEditing = (
  widget: ViewWidget,
  selected: boolean,
  onSelect: (widget: string) => void,
  onArrange: Arrange,
): CellEditing => ({
  className: `relative scroll-mt-20 ${selected ? SELECTED_CLASS : SELECTABLE_CLASS}`,
  control: (
    <>
      <SelectButton widget={widget} selected={selected} onSelect={onSelect} />
      {selected ? <Handles widget={widget} onArrange={onArrange} /> : null}
    </>
  ),
});

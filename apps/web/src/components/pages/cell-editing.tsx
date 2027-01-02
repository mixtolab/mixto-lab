"use client";

/**
 * What the page editor puts on the cell of a widget (ADR 0329): how it marks it, the way to choose
 * it without a pointer and, once chosen, the handles that move and resize it (ADR 0352). It is
 * here, and not in the cell, so that the viewer of a published page does not download what only the
 * editor shows.
 */
import { Move, MoveDiagonal2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type PointerEvent as Pressed, type ReactNode, type RefObject, useEffect } from "react";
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

/**
 * What does something of its own on being clicked: there the click does not choose the widget. What
 * chooses a part of it (a figure, a row) does both: it may take the whole widget, and then there
 * would be nowhere else to click it (ADR 0423). The same goes for a widget without a frame, like a
 * filter: its button is all there is of it, and with the mouse its settings could not be opened.
 */
const ACTS =
  "a,button:not([aria-pressed]),[data-mx-select],input,select,textarea,label,summary,[role=button],[role=combobox],[role=tab]";

/**
 * The whole cell is clicked, and its button is there for the keyboard. What is clicked goes first: to
 * choose the widget draws it again, and a radio that is drawn in the middle of its own click goes back
 * to what it was without anybody hearing that it was ticked.
 */
export function useCellChoice(
  area: RefObject<HTMLElement | null>,
  onChoose: (widget: string) => void,
): void {
  useEffect(() => {
    const element = area.current;
    const choose = (event: MouseEvent) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      const cell = event.target.closest<HTMLElement>("[data-mx-cell]");
      const acts = event.target.closest(ACTS);
      if (!cell) return;
      const whole = cell.dataset.mxFrame === "bare" && !acts?.matches("[data-mx-select]");
      if (acts && cell.contains(acts) && !whole) return;
      setTimeout(() => onChoose(cell.dataset.mxCell ?? ""), 0);
    };
    element?.addEventListener("click", choose);
    return () => element?.removeEventListener("click", choose);
  }, [area, onChoose]);
}

/** The way in for whoever does not use a pointer; with one, the whole cell is clicked. */
function ChooseButton({
  label,
  pressed,
  onChoose,
}: {
  label: string;
  pressed?: boolean;
  onChoose: () => void;
}) {
  return (
    <button
      type="button"
      data-mx-select=""
      aria-pressed={pressed}
      className="sr-only focus-visible:not-sr-only focus-visible:absolute focus-visible:top-1 focus-visible:right-1 focus-visible:layer-popover focus-visible:rounded-theme focus-visible:bg-primary focus-visible:px-3 focus-visible:py-2 focus-visible:text-caption focus-visible:text-primary-foreground"
      onClick={onChoose}
    >
      {label}
    </button>
  );
}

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
  const { title } = widget;
  return (
    <ChooseButton
      label={title === null ? t("configureUntitled") : t("configure", { name: title })}
      pressed={selected}
      onChoose={() => onSelect(widget.id)}
    />
  );
}

/** A cell that is taken as it is: nothing in it is changed yet. */
export const choosingCell = (
  widget: string,
  label: string,
  onChoose: (widget: string) => void,
  /** What is seen in the place of what it cannot draw. */
  instead: ReactNode,
): CellEditing => ({
  className: `relative ${SELECTABLE_CLASS}`,
  control: <ChooseButton label={label} onChoose={() => onChoose(widget)} />,
  instead,
});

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
  className: `relative scroll-mt-31 md:scroll-mt-17 lg:scroll-mt-3 ${selected ? SELECTED_CLASS : SELECTABLE_CLASS}`,
  control: (
    <>
      <SelectButton widget={widget} selected={selected} onSelect={onSelect} />
      {selected ? <Handles widget={widget} onArrange={onArrange} /> : null}
    </>
  ),
});

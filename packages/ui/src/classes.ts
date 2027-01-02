/**
 * The classes of the pieces. They live without `"use client"` so that screens built on the server
 * also use them: what a client file exports cannot be read from the server. Only classes that come
 * from the theme (ADR 0141): no color, size or layer by hand.
 */
import type { BadgeTone, ButtonVariant } from "./catalog";
import { cn } from "./cn";

/**
 * The size of a control (ADR 0292): `default` is that of a form or an action, and `small` that of a
 * toolbar (a filter, a view picker, «Nuevo»). The heights and font are those of the approved
 * sample; on a phone both measure what is touched with a finger.
 */
export type ControlSize = "default" | "small";

/**
 * How a control answers (ADR 0305): its colors change without a jump and, while it is pressed, it
 * gives a little.
 */
const answers = "transition-[color,background-color,border-color,box-shadow,opacity,scale]";
const pressed = "motion-safe:not-disabled:not-aria-disabled:active:scale-97";

// The text of a button takes one line: it has the height of one, and a second would stick out of it.
// Beside a field, the field is what gives way. A name that comes from the data goes in its own
// `<span className="min-w-0 truncate">`, so that a long one is cut where the button ends.
const buttonBase = cn(
  "inline-flex max-w-full items-center justify-center gap-1.5 rounded-theme whitespace-nowrap font-emphasis disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
  answers,
  pressed,
);

const buttonSizes: Record<ControlSize, string> = {
  default: "h-control text-support",
  small: "h-control-small text-caption",
};

const buttonVariants: Record<ButtonVariant, string> = {
  primary: "bg-primary text-primary-foreground not-disabled:hover:opacity-90",
  secondary:
    "border border-border-strong bg-surface text-surface-foreground shadow-raised not-disabled:hover:bg-accent not-disabled:hover:text-accent-foreground",
  ghost: "text-foreground not-disabled:hover:bg-accent not-disabled:hover:text-accent-foreground",
  danger: "bg-danger text-danger-foreground not-disabled:hover:opacity-90",
};

export function buttonClass(
  variant: ButtonVariant = "primary",
  size: ControlSize = "default",
): string {
  return cn(
    buttonBase,
    buttonSizes[size],
    size === "small" ? "px-2" : "px-control-x",
    buttonVariants[variant],
  );
}

/** An icon-only button: square, as tall as a control. */
export function iconButtonClass(
  variant: ButtonVariant = "ghost",
  size: ControlSize = "default",
): string {
  // Without side padding: with it, the icon does not fit in the square and is left with no width.
  return cn(
    buttonBase,
    buttonSizes[size],
    buttonVariants[variant],
    size === "small" ? "w-control-small" : "w-control",
    "shrink-0",
  );
}

const control =
  "w-full rounded-theme border border-input-border bg-background px-control-x text-body text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground aria-[invalid=true]:border-danger";

export const inputClass = cn("h-control", control);
export const textAreaClass = cn("min-h-control py-2", control);
/**
 * The button of our own picker or date (`SelectInput`, `DateInput`): it looks like a field, with
 * what is chosen on the left and its icon on the right.
 */
export const selectClass = cn(
  "flex h-control min-w-0 items-center justify-between gap-2 text-left data-[placeholder=true]:text-muted-foreground",
  control,
);

/**
 * A light button that opens something: a filter or a picker. `active` marks it with something
 * chosen. In a toolbar it is a small control; in a page's filter row, the size of a field (ADR
 * 0292).
 */
export function chipClass(active = false, size: ControlSize = "small"): string {
  return cn(
    "inline-flex max-w-full items-center gap-1.5 rounded-theme border whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50",
    answers,
    pressed,
    size === "small" ? "h-control-small px-2 text-caption" : "h-control px-2.5 text-support",
    active
      ? "border-primary bg-accent font-emphasis text-accent-foreground"
      : "border-border-strong bg-surface text-foreground shadow-raised not-disabled:hover:bg-accent not-disabled:hover:text-accent-foreground",
  );
}

/**
 * The options of a view together in a single piece, as in the sample: a rail with the veil of what
 * is grouped and the chosen one the color of a card, with its edge and raised: that way in light it
 * is lighter than the rail and in dark, deeper. `segmentClass` is that of each option.
 */
export function segmentedClass(size: ControlSize = "small"): string {
  return cn(
    "inline-flex max-w-full shrink-0 items-stretch gap-0.5 overflow-x-auto rounded-theme-large bg-accent p-0.5",
    size === "small" ? "h-control-small" : "h-control",
  );
}
export function segmentClass(active: boolean, size: ControlSize = "small"): string {
  return cn(
    "inline-flex shrink-0 items-center gap-1.5 rounded-theme border font-emphasis whitespace-nowrap text-caption motion-colors",
    size === "small" ? "px-2" : "px-2.5",
    active
      ? "bg-surface text-surface-foreground shadow-raised"
      : "border-transparent text-muted-foreground hover:text-foreground",
  );
}

/**
 * The box a button opens. It measures at most the height left on the screen (Radix gives it) and
 * scrolls inside: on a phone, what is at the bottom (an «Aplicar») is always reached (ADR 0292).
 */
const popover =
  "motion-menu layer-popover max-h-(--radix-popover-content-available-height) max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-theme border bg-menu text-menu-foreground shadow-floating";
export const popoverContentClass = cn(popover, "p-3");
/** That of a list of options: with the padding of a menu, so that the rows reach the edge. */
export const popoverMenuClass = cn(popover, "p-1");
export const menuContentClass =
  "motion-menu layer-popover min-w-56 max-w-[calc(100vw-2rem)] rounded-theme border bg-menu p-1 text-menu-foreground shadow-floating";
export const menuLabelClass = "px-2 py-1.5 text-caption font-emphasis text-muted-foreground";
export const menuItemClass =
  "flex min-h-control cursor-pointer select-none items-center gap-2 rounded-theme px-2 text-body outline-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground";
export const menuSeparatorClass = "my-1 h-px bg-border";

/**
 * A tab of a horizontal bar, be it a button or a link.
 *
 * - The stripe of the chosen one measures 2 px (`border-b-thick`) and rests on the bottom edge of
 *   the bar (`-mb-px`), without vertical clipping in the container. It goes in its `::before`, so
 *   that it can grow in its place when it is chosen (ADR 0305).
 * - The focus outline goes inside (`focus-visible:-outline-offset-2`) so that the box with
 *   horizontal scrolling does not clip it.
 */
export function tabItemClass(active: boolean): string {
  return cn(
    "relative -mb-px inline-flex h-tab shrink-0 items-center border-b-thick border-transparent px-2.5 text-support font-emphasis motion-colors focus-visible:-outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 max-md:h-touch",
    active
      ? "motion-underline text-foreground before:absolute before:inset-x-0 before:-bottom-(--mx-border-thick) before:border-b-thick before:border-foreground"
      : "text-muted-foreground not-disabled:hover:text-foreground",
  );
}

const badgeTones: Record<BadgeTone, string> = {
  neutral: "text-muted-foreground",
  primary: "border-primary text-primary",
  success: "border-success text-success",
  warning: "border-warning text-warning",
  danger: "border-danger text-danger",
};

export function badgeClass(tone: BadgeTone = "neutral"): string {
  return cn(
    "inline-flex items-center gap-1 rounded-pill border bg-background px-2 py-0.5 text-caption font-emphasis",
    badgeTones[tone],
  );
}

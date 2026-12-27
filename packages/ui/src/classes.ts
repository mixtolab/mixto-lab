/**
 * Las clases de las piezas. Viven sin `"use client"` para que las usen también las pantallas que
 * se arman en el servidor: lo que un archivo de cliente exporta no se puede leer desde el
 * servidor. Solo clases que salen del tema (ADR 0141): ningún color, tamaño ni capa a mano.
 */
import type { BadgeTone, ButtonVariant } from "./catalog";
import { cn } from "./cn";

const buttonBase =
  "inline-flex h-control items-center justify-center gap-2 rounded-theme text-body font-emphasis disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

const buttonVariants: Record<ButtonVariant, string> = {
  primary: "bg-primary text-primary-foreground not-disabled:hover:opacity-90",
  secondary:
    "border bg-surface text-surface-foreground not-disabled:hover:bg-accent not-disabled:hover:text-accent-foreground",
  ghost: "text-foreground not-disabled:hover:bg-accent not-disabled:hover:text-accent-foreground",
  danger: "bg-danger text-danger-foreground not-disabled:hover:opacity-90",
};

export function buttonClass(variant: ButtonVariant = "primary"): string {
  return cn(buttonBase, "px-4", buttonVariants[variant]);
}

/** Un botón de solo ícono: cuadrado, del alto de un control. */
export function iconButtonClass(variant: ButtonVariant = "ghost"): string {
  // Sin relleno de lado: con él, el ícono no cabe en el cuadrado y queda sin ancho.
  return cn(buttonBase, buttonVariants[variant], "w-control shrink-0");
}

const control =
  "w-full rounded-theme border border-input-border bg-background px-control-x text-body text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground aria-[invalid=true]:border-danger";

export const inputClass = cn("h-control", control);
export const textAreaClass = cn("min-h-control py-2", control);
/** Un `<select>` propio del navegador. `read-only` calza siempre en él, así que no se usa. */
export const selectClass =
  "h-control w-full rounded-theme border border-input-border bg-background px-control-x text-body text-foreground disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground aria-[invalid=true]:border-danger";

/**
 * Un botón liviano de una barra de herramientas, que abre algo: un filtro o un selector. `active`
 * lo marca con algo elegido.
 */
export function chipClass(active = false): string {
  return cn(
    "inline-flex h-control max-w-full items-center gap-2 rounded-theme border px-3 text-body disabled:cursor-not-allowed disabled:opacity-50",
    active
      ? "border-primary bg-accent font-emphasis text-accent-foreground"
      : "text-foreground not-disabled:hover:bg-accent not-disabled:hover:text-accent-foreground",
  );
}

export const popoverContentClass =
  "layer-popover max-w-[calc(100vw-2rem)] rounded-theme border bg-menu p-3 text-menu-foreground shadow-floating";
export const menuContentClass =
  "layer-popover min-w-56 max-w-[calc(100vw-2rem)] rounded-theme border bg-menu p-1 text-menu-foreground shadow-floating";
export const menuLabelClass = "px-2 py-1.5 text-caption font-emphasis text-muted-foreground";
export const menuItemClass =
  "flex min-h-control cursor-pointer select-none items-center gap-2 rounded-theme px-2 text-body outline-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground";
export const menuSeparatorClass = "my-1 h-px bg-border";

/**
 * Una pestaña de una barra horizontal, sea un botón o un enlace.
 *
 * - La raya de la elegida mide 2 px (`border-b-thick`) y se apoya sobre el borde inferior de la
 *   barra (`-mb-px`), sin recorte vertical en el contenedor.
 * - El contorno de foco va por dentro (`focus-visible:-outline-offset-2`) para que la caja con
 *   desplazamiento horizontal no lo recorte.
 */
export function tabItemClass(active: boolean): string {
  return cn(
    "-mb-px inline-flex h-control shrink-0 items-center border-b-thick px-3 text-body focus-visible:-outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
    active
      ? "border-primary font-emphasis text-foreground"
      : "border-transparent text-muted-foreground not-disabled:hover:text-foreground",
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

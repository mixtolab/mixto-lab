/**
 * Las clases de las piezas. Viven sin `"use client"` para que las usen también las pantallas que
 * se arman en el servidor: lo que un archivo de cliente exporta no se puede leer desde el
 * servidor. Solo clases que salen del tema (ADR 0141): ningún color, tamaño ni capa a mano.
 */
import type { BadgeTone, ButtonVariant } from "./catalog";
import { cn } from "./cn";

/**
 * El tamaño de un control (ADR 0292): `default` es el de un formulario o una acción, y `small` el
 * de una barra de herramientas (un filtro, un selector de vista, «Nuevo»). Las alturas y la letra
 * son las de la muestra aprobada; en teléfono los dos miden lo que se toca con el dedo.
 */
export type ControlSize = "default" | "small";

// Sin `whitespace-nowrap`: un texto largo (un nombre que viene de los datos) se parte antes que
// salirse del botón y de la pantalla.
const buttonBase =
  "inline-flex items-center justify-center gap-1.5 rounded-theme font-emphasis disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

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

/** Un botón de solo ícono: cuadrado, del alto de un control. */
export function iconButtonClass(
  variant: ButtonVariant = "ghost",
  size: ControlSize = "default",
): string {
  // Sin relleno de lado: con él, el ícono no cabe en el cuadrado y queda sin ancho.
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
 * El botón de un selector o de una fecha propios (`SelectInput`, `DateInput`): tiene el aspecto de
 * un campo, con lo elegido a la izquierda y su ícono a la derecha.
 */
export const selectClass = cn(
  "flex h-control min-w-0 items-center justify-between gap-2 text-left data-[placeholder=true]:text-muted-foreground",
  control,
);

/**
 * Un botón liviano que abre algo: un filtro o un selector. `active` lo marca con algo elegido. En
 * una barra de herramientas es un control chico; en la fila de filtros de una página, del tamaño
 * de un campo (ADR 0292).
 */
export function chipClass(active = false, size: ControlSize = "small"): string {
  return cn(
    "inline-flex max-w-full items-center gap-1.5 rounded-theme border disabled:cursor-not-allowed disabled:opacity-50",
    size === "small" ? "h-control-small px-2 text-caption" : "h-control px-2.5 text-support",
    active
      ? "border-primary bg-accent font-emphasis text-accent-foreground"
      : "border-border-strong bg-surface text-foreground shadow-raised not-disabled:hover:bg-accent not-disabled:hover:text-accent-foreground",
  );
}

/**
 * Las opciones de una vista juntas en una sola pieza, como en la muestra: un carril con el
 * velo de lo agrupado y la elegida del color de una tarjeta, con su filo y levantada: así en claro
 * es más clara que el carril y en oscuro, más honda. `segmentClass` es el de
 * cada opción.
 */
export function segmentedClass(size: ControlSize = "small"): string {
  return cn(
    "inline-flex max-w-full shrink-0 items-stretch gap-0.5 overflow-x-auto rounded-theme-large bg-accent p-0.5",
    size === "small" ? "h-control-small" : "h-control",
  );
}
export function segmentClass(active: boolean, size: ControlSize = "small"): string {
  return cn(
    "inline-flex shrink-0 items-center gap-1.5 rounded-theme border font-emphasis whitespace-nowrap text-caption",
    size === "small" ? "px-2" : "px-2.5",
    active
      ? "bg-surface text-surface-foreground shadow-raised"
      : "border-transparent text-muted-foreground hover:text-foreground",
  );
}

/**
 * El cuadro que abre un botón. Mide a lo más el alto que queda en la pantalla (lo da Radix) y se
 * desplaza por dentro: en un teléfono, lo de abajo (un «Aplicar») siempre se alcanza (ADR 0292).
 */
const popover =
  "layer-popover max-h-(--radix-popover-content-available-height) max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-theme border bg-menu text-menu-foreground shadow-floating";
export const popoverContentClass = cn(popover, "p-3");
/** El de una lista de opciones: con el relleno de un menú, para que las filas lleguen al borde. */
export const popoverMenuClass = cn(popover, "p-1");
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
    "-mb-px inline-flex h-tab shrink-0 items-center border-b-thick px-2.5 text-support font-emphasis focus-visible:-outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 max-md:h-touch",
    active
      ? "border-foreground text-foreground"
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

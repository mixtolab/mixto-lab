"use client";

import type { ComponentProps, MouseEvent } from "react";
import type { ButtonVariant } from "./catalog";
import { buttonClass, iconButtonClass } from "./classes";
import { cn } from "./cn";
import { Spinner } from "./icons";

export type ButtonProps = ComponentProps<"button"> & {
  variant?: ButtonVariant;
  /** Solo un ícono: pide `aria-label`. */
  icon?: boolean;
  /**
   * Trabajando: no vuelve a actuar y muestra el giro. No usa `disabled` para que el foco no se
   * pierda mientras tanto; el clic (también el que hacen Enter y Espacio, y el envío de un
   * formulario con Enter) se anula.
   */
  loading?: boolean;
};

export function Button({
  variant = "primary",
  icon = false,
  loading = false,
  type = "button",
  className,
  onClick,
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        if (loading) event.preventDefault();
        else onClick?.(event);
      }}
      className={cn(icon ? iconButtonClass(variant) : buttonClass(variant), className)}
    >
      {loading ? <Spinner /> : null}
      {loading && icon ? null : children}
    </button>
  );
}

"use client";

import type { ComponentProps, MouseEvent } from "react";
import type { ButtonVariant } from "./catalog";
import { buttonClass, iconButtonClass } from "./classes";
import { cn } from "./cn";
import { Spinner } from "./icons";

export type ButtonProps = ComponentProps<"button"> & {
  variant?: ButtonVariant;
  /** Only an icon: it asks for `aria-label`. */
  icon?: boolean;
  /**
   * Working: it does not act again and shows the spinner. It does not use `disabled` so that focus
   * is not lost meanwhile; the click (also the one Enter and Space make, and the submission of a
   * form with Enter) is cancelled.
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

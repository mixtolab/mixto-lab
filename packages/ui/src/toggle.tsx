"use client";

/**
 * Checkbox and switch: they are the browser's `<input type="checkbox">`, so the keyboard, the form
 * and the screen reader already work. They are drawn without the system's own appearance
 * (`appearance-none`), which would paint colors foreign to the theme.
 */
import { type ComponentProps, useEffect, useId, useRef } from "react";
import { cn } from "./cn";
import { Icon, Spinner } from "./icons";

type ToggleProps = Omit<ComponentProps<"input">, "type" | "id" | "ref"> & {
  label: string;
  error?: string | undefined;
};

function Note({ id, error }: { id: string; error: string | undefined }) {
  return error ? (
    <p id={id} role="alert" className="text-caption text-danger">
      {error}
    </p>
  ) : null;
}

export function Checkbox({
  label,
  error,
  indeterminate = false,
  className,
  onChange,
  ...props
}: ToggleProps & { indeterminate?: boolean }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  // The intermediate state has no attribute: it is set on the element. The browser erases it on
  // checking, so it is put back if whoever rules keeps asking for it.
  const apply = () => {
    if (input.current) input.current.indeterminate = indeterminate;
  };
  useEffect(apply);
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <label className="flex min-h-control cursor-pointer items-center gap-2 text-body has-disabled:cursor-not-allowed has-disabled:opacity-50">
        <span className="relative inline-flex size-5 shrink-0">
          <input
            {...props}
            ref={input}
            type="checkbox"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? id : undefined}
            onChange={(event) => {
              onChange?.(event);
              queueMicrotask(apply);
            }}
            className="peer motion-check size-full cursor-[inherit] appearance-none rounded-theme-small border border-input-border bg-background checked:border-primary checked:bg-primary indeterminate:border-primary indeterminate:bg-primary aria-[invalid=true]:border-danger"
          />
          <span className="pointer-events-none invisible absolute inset-0 flex items-center justify-center text-primary-foreground peer-checked:visible peer-indeterminate:invisible">
            <Icon name="check" />
          </span>
          <span className="pointer-events-none invisible absolute inset-0 flex items-center justify-center text-primary-foreground peer-indeterminate:visible">
            <Icon name="minus" />
          </span>
        </span>
        {label}
      </label>
      <Note id={id} error={error} />
    </div>
  );
}

export function Switch({
  label,
  error,
  loading = false,
  className,
  onClick,
  ...props
}: ToggleProps & { loading?: boolean }) {
  const id = useId();
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <label className="flex min-h-control max-md:min-h-touch cursor-pointer items-center gap-2 text-body has-disabled:cursor-not-allowed has-disabled:opacity-50">
        <span className="relative inline-flex h-6 w-10 shrink-0 md:h-4.5 md:w-8">
          <input
            {...props}
            type="checkbox"
            // biome-ignore lint/a11y/useAriaPropsForRole: in a browser checkbox the state is given by `checked`; HTML-ARIA asks not to write `aria-checked`
            role="switch"
            aria-busy={loading || undefined}
            aria-disabled={loading || undefined}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? id : undefined}
            // While saving it does not change again, without losing focus.
            onClick={(event) => {
              if (loading) event.preventDefault();
              else onClick?.(event);
            }}
            className="peer size-full cursor-[inherit] appearance-none rounded-pill border border-input-border bg-muted checked:border-primary checked:bg-primary aria-[invalid=true]:border-danger"
          />
          <span className="pointer-events-none absolute top-1 left-1 size-4 rounded-pill bg-muted-foreground motion-switch peer-checked:translate-x-4 md:top-0.75 md:left-0.75 md:size-3 md:peer-checked:translate-x-3.5 peer-checked:bg-primary-foreground" />
        </span>
        {label}
        {loading ? <Spinner /> : null}
      </label>
      <Note id={id} error={error} />
    </div>
  );
}

"use client";

/**
 * El buscador liviano de una barra: la lupa dentro del campo y sin rótulo a la vista (el nombre lo
 * oye quien no la ve). Filtra mientras se escribe; no lleva botón de «Buscar».
 *
 * El ancho que toma dentro de una fila lo pone cada barra con `className`: la pieza no lo sabe,
 * porque en una columna la misma regla mandaría sobre el alto.
 */
import type { ComponentProps } from "react";
import { inputClass } from "./classes";
import { cn } from "./cn";
import { Icon } from "./icons";

export function SearchField({
  label,
  className,
  ...props
}: Omit<ComponentProps<"input">, "type" | "aria-label"> & { label: string }) {
  return (
    <div className={cn("min-w-0 max-w-80", className)}>
      {/* La lupa se ubica en una caja del alto del campo, mida lo que mida la pieza. */}
      <div className="relative flex">
        <Icon
          name="search"
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <input
          placeholder={label}
          {...props}
          type="search"
          aria-label={label}
          className={cn(inputClass, "min-w-0 pl-9")}
        />
      </div>
    </div>
  );
}

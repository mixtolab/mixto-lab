"use client";

/**
 * La barra de una lista (ADR 0241 y 0243): el buscador liviano y sus selectores en una sola línea,
 * cada uno un botón que dice lo elegido. Filtra
 * mientras se escribe y al elegir, sin botón: lo elegido va en la dirección, que el servidor lee
 * para armar la lista y que se puede compartir o recargar. Sin JavaScript es un formulario normal
 * y Enter lo envía.
 */
import { ChoiceMenu, SearchField } from "@mixto/ui";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";

export interface ToolbarSelect {
  /** El parámetro de la dirección. */
  readonly name: string;
  readonly label: string;
  readonly value: string;
  /** La primera suele ser la que no filtra, con valor vacío. */
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

export interface ToolbarSearch {
  readonly name: string;
  readonly label: string;
  /** Lo que se lee dentro del campo vacío, corto: el rótulo entero no siempre cabe. */
  readonly placeholder?: string;
  readonly value: string;
  readonly maxLength?: number;
}

/** La consulta de la dirección con lo que filtra; lo vacío no se escribe. */
export function filterQuery(values: Readonly<Record<string, string>>): string {
  const query = new URLSearchParams(
    Object.entries(values).filter(([, value]) => value.trim() !== ""),
  ).toString();
  return query === "" ? "" : `?${query}`;
}

export function ListToolbar({
  search,
  selects = [],
}: {
  search: ToolbarSearch;
  selects?: readonly ToolbarSelect[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const applied: Readonly<Record<string, string>> = {
    [search.name]: search.value,
    ...Object.fromEntries(selects.map((select) => [select.name, select.value])),
  };
  /** Lo que hay en los controles. La dirección va detrás: no pisa lo que se está escribiendo. */
  const [values, setValues] = useState(applied);
  /**
   * La dirección también cambia sin pasar por aquí (el enlace de la barra lateral lleva a la lista
   * entera): ahí los controles la siguen. Se mira cuando ya no hay una navegación propia en camino.
   */
  const address = filterQuery(applied);
  const [seen, setSeen] = useState(address);
  if (!pending && address !== seen) {
    setSeen(address);
    if (address !== filterQuery(values)) setValues(applied);
  }
  const apply = (name: string, value: string) => {
    const next = { ...values, [name]: value };
    setValues(next);
    // La última navegación gana: una respuesta atrasada no reemplaza a lo escrito después.
    startTransition(() => router.replace(`${pathname}${filterQuery(next)}`, { scroll: false }));
  };

  return (
    <form
      method="get"
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        apply(search.name, values[search.name] ?? "");
      }}
    >
      <SearchField
        className="grow basis-40"
        label={search.label}
        placeholder={search.placeholder ?? search.label}
        name={search.name}
        maxLength={search.maxLength}
        value={values[search.name] ?? ""}
        onChange={(event) => apply(search.name, event.target.value)}
      />
      {selects.map((select) => (
        <div key={select.name} className="max-w-full">
          <ChoiceMenu
            label={select.label}
            value={values[select.name] ?? ""}
            options={select.options}
            onChange={(value) => apply(select.name, value)}
          />
          {/* Enter en el buscador, sin JavaScript, no pierde lo que ya estaba elegido. */}
          <input type="hidden" name={select.name} value={values[select.name] ?? ""} />
        </div>
      ))}
    </form>
  );
}

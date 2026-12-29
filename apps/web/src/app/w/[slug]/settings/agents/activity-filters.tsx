"use client";

import { ChoiceMenu } from "@mixto/ui";
import { usePathname, useRouter } from "next/navigation";
import { useTransition } from "react";
import { filterQuery, type ToolbarSelect } from "@/components/list-toolbar";

/**
 * Los filtros de la actividad: dos botones con menú, como las listas de la app (ADR 0243). Lo elegido
 * va en la dirección, que el servidor lee; al cambiar un filtro la lista parte del principio.
 */
export function ActivityFilters({ selects }: { selects: readonly ToolbarSelect[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const [, startTransition] = useTransition();
  const apply = (name: string, value: string) => {
    const next = Object.fromEntries(
      selects.map((select) => [select.name, select.name === name ? value : select.value]),
    );
    startTransition(() => router.replace(`${pathname}${filterQuery(next)}`, { scroll: false }));
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {selects.map((select) => (
        <div key={select.name} className="max-w-full">
          <ChoiceMenu
            label={select.label}
            value={select.value}
            options={select.options}
            onChange={(value) => apply(select.name, value)}
          />
        </div>
      ))}
    </div>
  );
}

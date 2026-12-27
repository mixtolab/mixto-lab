import type { ReactNode } from "react";

export interface Stat {
  key: string;
  label: string;
  value: ReactNode;
  icon: ReactNode;
}

/** Las cifras de arriba de una pantalla: una sola tarjeta partida en columnas. */
export function StatStrip({ label, stats }: { label: string; stats: readonly Stat[] }) {
  if (stats.length === 0) return null;
  return (
    <dl
      aria-label={label}
      className="flex flex-col overflow-hidden rounded-theme-large border bg-card text-card-foreground sm:flex-row"
    >
      {stats.map((stat) => (
        <div
          key={stat.key}
          className="flex flex-1 flex-col gap-1.5 border-b px-4 py-3.5 last:border-b-0 sm:border-r sm:border-b-0 sm:last:border-r-0"
        >
          <dt className="flex items-center gap-2 text-caption text-muted-foreground">
            {stat.icon}
            {stat.label}
          </dt>
          <dd className="numeric text-title font-strong">{stat.value}</dd>
        </div>
      ))}
    </dl>
  );
}

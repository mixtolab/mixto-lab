"use client";

import { buttonClass } from "./classes";
import { Icon } from "./icons";
import { pageRange } from "./page-range";

/**
 * Anterior, dónde se está y siguiente. En los extremos el botón queda sin efecto pero sigue
 * recibiendo el foco (`aria-disabled`): quien avanza con Enter no pierde su lugar al llegar.
 */
export function Pagination({
  page,
  pageCount,
  onPageChange,
  labels,
}: {
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
  /** `position` ya viene traducido y con los números ("Página 2 de 5"). */
  labels: { navigation: string; previous: string; next: string; position: string };
}) {
  const range = pageRange(page, pageCount);
  const step = (to: number, label: string, icon: "previous" | "next") => {
    const off = to < 1 || to > range.pageCount;
    return (
      <button
        type="button"
        aria-disabled={off || undefined}
        onClick={() => {
          if (!off) onPageChange(to);
        }}
        className={buttonClass("secondary")}
      >
        {icon === "previous" ? <Icon name={icon} /> : null}
        {label}
        {icon === "next" ? <Icon name={icon} /> : null}
      </button>
    );
  };
  return (
    <nav aria-label={labels.navigation} className="flex flex-wrap items-center gap-3">
      {step(range.page - 1, labels.previous, "previous")}
      <span aria-live="polite" className="numeric text-body text-muted-foreground">
        {labels.position}
      </span>
      {step(range.page + 1, labels.next, "next")}
    </nav>
  );
}

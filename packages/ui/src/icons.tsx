"use client";

/**
 * Los íconos de las piezas. **De cliente a propósito** (ADR 0147): un `<svg>` dibujado por un
 * componente de servidor puede llegar en partes, y la política de contenido lo bloquea.
 */
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  CircleAlert,
  Clock,
  Inbox,
  Info,
  ListFilter,
  Loader2,
  Lock,
  type LucideIcon,
  Minus,
  Scissors,
  Search,
  X,
} from "lucide-react";

const ICONS = {
  alert: AlertTriangle,
  arrowDown: ArrowDown,
  arrowUp: ArrowUp,
  check: Check,
  success: CheckCircle2,
  previous: ChevronLeft,
  next: ChevronRight,
  unsorted: ChevronsUpDown,
  danger: CircleAlert,
  clock: Clock,
  empty: Inbox,
  info: Info,
  spinner: Loader2,
  lock: Lock,
  minus: Minus,
  cut: Scissors,
  close: X,
  search: Search,
  expand: ChevronDown,
  filter: ListFilter,
} as const satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, className = "size-4" }: { name: IconName; className?: string }) {
  const Shape = ICONS[name];
  return <Shape aria-hidden data-icon={name} className={`shrink-0 ${className}`} />;
}

/** El giro de una espera. Con movimiento reducido no gira. */
export function Spinner({ className = "size-4" }: { className?: string }) {
  return <Icon name="spinner" className={`motion-safe:animate-spin ${className}`} />;
}

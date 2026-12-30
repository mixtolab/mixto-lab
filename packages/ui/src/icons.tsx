"use client";

/**
 * The icons of the pieces. **Client on purpose** (ADR 0147): an `<svg>` drawn by a server component
 * may arrive in parts, and the content policy blocks it.
 */
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  CircleAlert,
  Clock,
  Coins,
  Hash,
  Inbox,
  Info,
  ListFilter,
  Loader2,
  Lock,
  type LucideIcon,
  Minus,
  Percent,
  Scissors,
  Search,
  Share2,
  Sparkles,
  Star,
  Target,
  Type,
  User,
  X,
} from "lucide-react";

const ICONS = {
  alert: AlertTriangle,
  arrowDown: ArrowDown,
  arrowUp: ArrowUp,
  calendar: CalendarDays,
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
  share: Share2,
  sparkles: Sparkles,
  star: Star,
  expand: ChevronDown,
  filter: ListFilter,
  coins: Coins,
  number: Hash,
  percent: Percent,
  text: Type,
  target: Target,
  compare: ArrowLeftRight,
  user: User,
} as const satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, className = "size-4" }: { name: IconName; className?: string }) {
  const Shape = ICONS[name];
  return <Shape aria-hidden data-icon={name} className={`shrink-0 ${className}`} />;
}

/** The spinner of a wait. With reduced motion it does not spin. */
export function Spinner({ className = "size-4" }: { className?: string }) {
  return <Icon name="spinner" className={`motion-safe:animate-spin ${className}`} />;
}

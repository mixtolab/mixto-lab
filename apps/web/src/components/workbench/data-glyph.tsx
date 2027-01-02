import type { DatasetColumnType } from "@mixto/core";
import {
  Braces,
  Calendar,
  Clock,
  Hash,
  KeyRound,
  Lock,
  type LucideIcon,
  Sigma,
  SquareFunction,
  SquaresIntersect,
  ToggleLeft,
  Type,
} from "lucide-react";
import type { RowNote } from "@/lib/page-editor/data-list";

const TYPES: Readonly<Record<DatasetColumnType, LucideIcon>> = {
  text: Type,
  integer: Hash,
  decimal: Hash,
  float: Hash,
  boolean: ToggleLeft,
  date: Calendar,
  datetime: Calendar,
  time: Clock,
  json: Braces,
  binary: Braces,
};

/** The drawing a piece of data is recognized by, the same in the list and in the chart it is in. */
export function DataGlyph({
  type,
  measure = false,
  set = false,
  calculated = false,
  note = null,
  className = "",
}: {
  type: DatasetColumnType;
  /** Something calculated, not a column. */
  measure?: boolean;
  /** Who is in both periods (ADR 0430). */
  set?: boolean;
  /** A column that is calculated from others of its table (ADR 0520). */
  calculated?: boolean;
  note?: RowNote | null;
  className?: string;
}) {
  const Icon =
    note === "hidden"
      ? Lock
      : note === "joins"
        ? KeyRound
        : measure
          ? Sigma
          : set
            ? SquaresIntersect
            : calculated
              ? SquareFunction
              : TYPES[type];
  return <Icon aria-hidden className={`size-3.5 shrink-0 ${className}`} />;
}

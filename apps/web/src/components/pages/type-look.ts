import {
  ChartBar,
  ChartBarBig,
  ChartColumn,
  ChartLine,
  ChartNoAxesCombined,
  ChartNoAxesGantt,
  ChartPie,
  ChartScatter,
  ChartSpline,
  Gauge,
  Grid3x3,
  LayoutDashboard,
  ListChecks,
  ListFilter,
  ListOrdered,
  type LucideIcon,
  Rows3,
  Square,
  Table2,
  TextQuote,
} from "lucide-react";
import type { EditorWidgetType } from "@/lib/page-editor/model";
import { categoryLook } from "./category-look";

/** The drawings a type can ask for in its manifest (`icon`). Any other is that of its category. */
const DRAWINGS: Readonly<Record<string, LucideIcon>> = {
  "chart-bar": ChartColumn,
  "chart-bar-big": ChartBarBig,
  "chart-bars-percent": ChartBar,
  "chart-bridge": ChartNoAxesGantt,
  "chart-combo": ChartNoAxesCombined,
  "chart-donut": ChartPie,
  "chart-heatmap": Grid3x3,
  "chart-line": ChartLine,
  "chart-scatter": ChartScatter,
  "chart-spline": ChartSpline,
  "chart-treemap": LayoutDashboard,
  gauge: Gauge,
  "list-checks": ListChecks,
  "list-filter": ListFilter,
  "list-ordered": ListOrdered,
  "rows-3": Rows3,
  square: Square,
  table: Table2,
  "text-quote": TextQuote,
};

export const typeIcon = (type: Pick<EditorWidgetType, "icon" | "category">): LucideIcon =>
  DRAWINGS[type.icon ?? ""] ?? categoryLook(type.category).Icon;

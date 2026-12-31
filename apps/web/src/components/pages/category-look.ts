import {
  ChartColumn,
  ChartPie,
  ChartScatter,
  Gauge,
  LayoutDashboard,
  LayoutPanelTop,
  type LucideIcon,
  Shapes,
  SlidersHorizontal,
  Table2,
  Type,
} from "lucide-react";

interface CategoryLook {
  readonly Icon: LucideIcon;
  readonly tint: string;
}

/** The drawing and tint by which each category is recognized; the classes go whole for Tailwind. */
const CATEGORY_LOOKS: Readonly<Record<string, CategoryLook>> = {
  indicators: { Icon: Gauge, tint: "bg-muted text-chart-1" },
  series: { Icon: ChartColumn, tint: "bg-muted text-chart-2" },
  composition: { Icon: ChartPie, tint: "bg-muted text-chart-3" },
  relation: { Icon: ChartScatter, tint: "bg-muted text-chart-4" },
  tables: { Icon: Table2, tint: "bg-muted text-chart-5" },
  controls: { Icon: SlidersHorizontal, tint: "bg-muted text-chart-6" },
  content: { Icon: Type, tint: "bg-muted text-muted-foreground" },
  structure: { Icon: LayoutPanelTop, tint: "bg-muted text-muted-foreground" },
  free: { Icon: Shapes, tint: "bg-muted text-muted-foreground" },
};
const OTHER_LOOK: CategoryLook = {
  Icon: LayoutDashboard,
  tint: "bg-muted text-muted-foreground",
};

export const categoryLook = (category: string): CategoryLook =>
  CATEGORY_LOOKS[category] ?? OTHER_LOOK;

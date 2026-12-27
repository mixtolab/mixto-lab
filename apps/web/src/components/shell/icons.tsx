import {
  Boxes,
  Database,
  House,
  LayoutDashboard,
  type LucideIcon,
  Plug,
  Settings,
} from "lucide-react";
import type { NavIcon } from "@/lib/nav";

export const NAV_ICONS: Record<NavIcon, LucideIcon> = {
  home: House,
  pages: LayoutDashboard,
  connections: Plug,
  datasets: Database,
  models: Boxes,
  settings: Settings,
};

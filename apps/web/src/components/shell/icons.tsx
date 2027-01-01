import { Boxes, House, LayoutDashboard, type LucideIcon, Settings } from "lucide-react";
import type { NavIcon } from "@/lib/nav";

export const NAV_ICONS: Record<NavIcon, LucideIcon> = {
  home: House,
  pages: LayoutDashboard,
  data: Boxes,
  settings: Settings,
};

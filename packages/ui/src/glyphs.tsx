"use client";

/**
 * The drawings a name of the data may take (ADR 0307): a store, a category, an area. They are apart
 * from the icons of the pieces, which mean an action or a state: these mean nothing by themselves,
 * whoever builds the page chooses which one goes with each name.
 *
 * **Client on purpose** (ADR 0147), like `icons.tsx`.
 */
import {
  Briefcase,
  Building,
  CalendarCheck,
  ChartColumn,
  CircleDollarSign,
  CookingPot,
  Factory,
  Globe,
  Hammer,
  Headset,
  Heart,
  House,
  LampDesk,
  Leaf,
  type LucideIcon,
  MapPin,
  Mountain,
  Package,
  Percent,
  Phone,
  Receipt,
  Shirt,
  ShoppingCart,
  Snowflake,
  Sprout,
  Store,
  Sun,
  Tag,
  Target,
  Truck,
  Users,
  Wallet,
  Waves,
} from "lucide-react";

const SHAPES = {
  store: Store,
  building: Building,
  house: House,
  factory: Factory,
  truck: Truck,
  globe: Globe,
  pin: MapPin,
  waves: Waves,
  mountain: Mountain,
  sun: Sun,
  snow: Snowflake,
  leaf: Leaf,
  sprout: Sprout,
  hammer: Hammer,
  pot: CookingPot,
  lamp: LampDesk,
  shirt: Shirt,
  package: Package,
  cart: ShoppingCart,
  tag: Tag,
  phone: Phone,
  headset: Headset,
  users: Users,
  briefcase: Briefcase,
  heart: Heart,
  money: CircleDollarSign,
  wallet: Wallet,
  receipt: Receipt,
  percent: Percent,
  target: Target,
  calendar: CalendarCheck,
  chart: ChartColumn,
} as const satisfies Record<string, LucideIcon>;

export type GlyphName = keyof typeof SHAPES;

export function Glyph({ name, className = "size-4" }: { name: GlyphName; className?: string }) {
  const Shape = SHAPES[name];
  return <Shape aria-hidden data-glyph={name} className={`shrink-0 ${className}`} />;
}

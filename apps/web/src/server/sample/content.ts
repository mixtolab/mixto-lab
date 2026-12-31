/**
 * What the sample says in each interface language (ADR 0304): the names of the invented company,
 * the columns of its file and the titles of its page. It is data the person ends up owning and
 * editing, not text of the interface: that is why it is not in `messages`. A new language does not
 * compile until its own is here.
 */
import type { Accent } from "@mixto/widgets-kit/choices";
import type { GlyphChoice } from "@mixto/widgets-kit/names";
import type { Locale } from "@/i18n/locales";

/** Where a sale is made, and how many of every ten are made there. */
export interface SampleChannel {
  readonly name: string;
  readonly weight: number;
}

export interface SampleProduct {
  readonly name: string;
  readonly category: string;
  /** In a currency with cents. One without them has it multiplied (`priceScale`). */
  readonly price: number;
  /** The part of the price that is left after the cost. */
  readonly margin: number;
  /** Units a day in a store of average size. */
  readonly pace: number;
}

/** The drawing and the color by which a store or a category is recognized on the page. */
export interface SampleLook {
  readonly icon: GlyphChoice;
  readonly accent: Accent;
}

export interface SampleStore extends SampleLook {
  readonly name: string;
  /** Its size against the average one. */
  readonly size: number;
  /** How much its sales grow (or fall) from the first day to the last. */
  readonly growth: number;
}

/** The columns of the file. They are also the names whoever writes SQL uses. */
export interface SampleColumns {
  readonly day: string;
  readonly week: string;
  readonly store: string;
  readonly channel: string;
  readonly category: string;
  readonly product: string;
  readonly units: string;
  readonly sales: string;
  readonly margin: string;
  readonly goal: string;
}

export interface SampleContent {
  /** The connection, the dataset, the page and the folder of the last two. */
  readonly connection: string;
  readonly dataset: string;
  readonly datasetDescription: string;
  readonly page: string;
  readonly pageSlug: string;
  readonly folder: string;
  /** The table of the file. Its name is unique in the workspace: it must not take a common one. */
  readonly table: string;
  readonly columns: SampleColumns;
  readonly labels: SampleColumns & {
    readonly period: string;
    readonly ofGoal: string;
    readonly gap: string;
    readonly storesOnGoal: string;
    readonly weeksOnGoal: string;
    readonly status: string;
    readonly weeks: string;
  };
  readonly titles: {
    readonly stores: string;
    readonly products: string;
    readonly short: string;
    readonly weeks: string;
    readonly weeksNote: string;
    readonly lastWeek: string;
  };
  /** How a store or a category is doing against its goal. */
  readonly standing: {
    readonly behind: string;
    readonly close: string;
    readonly ahead: string;
    readonly onGoal: string;
    /** The view of the list with everything that is under its goal. */
    readonly underGoal: string;
  };
  readonly stores: readonly SampleStore[];
  readonly channels: readonly SampleChannel[];
  readonly categories: readonly (SampleLook & { readonly name: string })[];
  readonly products: readonly SampleProduct[];
}

/** The name its file is uploaded with. A sample that already exists is recognized by it. */
export const sampleFileName = (content: SampleContent): string => `${content.table}.csv`;

/** The figures of the company, the same in every language. */
const STORES = [
  { size: 1.35, growth: 0.22, icon: "building", accent: "chart1" },
  { size: 1.05, growth: 0.1, icon: "mountain", accent: "chart4" },
  { size: 0.85, growth: -0.14, icon: "waves", accent: "chart2" },
  { size: 0.7, growth: 0.32, icon: "sun", accent: "chart3" },
] as const;
const CATEGORIES = [
  { icon: "hammer", accent: "chart1" },
  { icon: "lamp", accent: "chart5" },
  { icon: "sprout", accent: "chart6" },
  { icon: "pot", accent: "chart3" },
] as const;
const CHANNELS = [6, 3, 1] as const;
const PRODUCTS = [
  { category: 0, price: 89.9, margin: 0.31, pace: 2.1 },
  { category: 0, price: 34.9, margin: 0.42, pace: 3.2 },
  { category: 0, price: 18.9, margin: 0.46, pace: 4.1 },
  { category: 1, price: 42.9, margin: 0.48, pace: 2.6 },
  { category: 1, price: 6.9, margin: 0.52, pace: 9.4 },
  { category: 1, price: 24.9, margin: 0.44, pace: 2.9 },
  { category: 2, price: 27.9, margin: 0.39, pace: 3.4 },
  { category: 2, price: 12.9, margin: 0.55, pace: 5.8 },
  { category: 2, price: 21.9, margin: 0.41, pace: 2.4 },
  { category: 3, price: 39.9, margin: 0.36, pace: 3.1 },
  { category: 3, price: 54.9, margin: 0.34, pace: 1.7 },
  { category: 3, price: 31.9, margin: 0.29, pace: 2.8 },
] as const;

type Four = readonly [string, string, string, string];
type Three = readonly [string, string, string];

function company(stores: Four, channels: Three, categories: Four, products: readonly Three[]) {
  const names = products.flat();
  return {
    stores: STORES.map((store, i) => ({ ...store, name: stores[i] ?? "" })),
    channels: CHANNELS.map((weight, i) => ({ weight, name: channels[i] ?? "" })),
    categories: CATEGORIES.map((look, i) => ({ ...look, name: categories[i] ?? "" })),
    products: PRODUCTS.map((product, i) => ({
      ...product,
      name: names[i] ?? "",
      category: categories[product.category] ?? "",
    })),
  };
}

export const SAMPLE_CONTENT: Readonly<Record<Locale, SampleContent>> = {
  es: {
    connection: "Ejemplo: ventas inventadas",
    dataset: "Ventas de ejemplo",
    datasetDescription:
      "Ventas inventadas de una empresa que no existe. Sirven para probar; se pueden borrar.",
    page: "Metas del trimestre",
    pageSlug: "metas-del-trimestre",
    folder: "Ejemplo",
    table: "ventas_ejemplo",
    columns: {
      day: "fecha",
      week: "semana",
      store: "tienda",
      channel: "canal",
      category: "categoria",
      product: "producto",
      units: "unidades",
      sales: "venta",
      margin: "margen",
      goal: "meta",
    },
    labels: {
      period: "Período",
      day: "Fecha",
      week: "Semana",
      store: "Tienda",
      channel: "Canal",
      category: "Categoría",
      product: "Producto",
      units: "Unidades",
      sales: "Venta",
      margin: "Margen",
      goal: "Meta",
      ofGoal: "De la meta",
      gap: "Contra la meta",
      storesOnGoal: "Tiendas en la meta",
      weeksOnGoal: "Semanas en la meta",
      status: "Estado",
      weeks: "12 semanas",
    },
    titles: {
      stores: "Tiendas",
      products: "Por producto",
      short: "Lo que falta",
      weeks: "Semana a semana",
      weeksNote: "sobre o bajo la meta",
      lastWeek: "Última semana",
    },
    standing: {
      behind: "Atrasada",
      close: "Cerca",
      ahead: "Adelante",
      onGoal: "En la meta",
      underGoal: "Bajo la meta",
    },
    ...company(
      ["Centro", "Norte", "Costa", "Sur"],
      ["Tienda", "En línea", "Teléfono"],
      ["Herramientas", "Iluminación", "Jardín", "Cocina"],
      [
        ["Taladro", "Juego de llaves", "Martillo"],
        ["Lámpara de mesa", "Bombilla", "Foco exterior"],
        ["Manguera", "Macetero", "Tijera de podar"],
        ["Sartén", "Juego de cuchillos", "Hervidor"],
      ],
    ),
  },
  en: {
    connection: "Sample: made-up sales",
    dataset: "Sample sales",
    datasetDescription:
      "Made-up sales of a company that does not exist. They are for trying things; delete them anytime.",
    page: "Goals this quarter",
    pageSlug: "goals-this-quarter",
    folder: "Sample",
    table: "sample_sales",
    columns: {
      day: "day",
      week: "week",
      store: "store",
      channel: "channel",
      category: "category",
      product: "product",
      units: "units",
      sales: "amount",
      margin: "margin",
      goal: "goal",
    },
    labels: {
      period: "Period",
      day: "Day",
      week: "Week",
      store: "Store",
      channel: "Channel",
      category: "Category",
      product: "Product",
      units: "Units",
      sales: "Sales",
      margin: "Margin",
      goal: "Goal",
      ofGoal: "Of goal",
      gap: "vs goal",
      storesOnGoal: "Stores on goal",
      weeksOnGoal: "Weeks on goal",
      status: "Status",
      weeks: "12 weeks",
    },
    titles: {
      stores: "Stores",
      products: "By product",
      short: "What falls short",
      weeks: "Week by week",
      weeksNote: "over or short of goal",
      lastWeek: "Last week",
    },
    standing: {
      behind: "Behind",
      close: "Close",
      ahead: "Ahead",
      onGoal: "On goal",
      underGoal: "Behind",
    },
    ...company(
      ["Downtown", "North", "Coast", "South"],
      ["In store", "Online", "Phone"],
      ["Tools", "Lighting", "Garden", "Kitchen"],
      [
        ["Drill", "Wrench set", "Hammer"],
        ["Table lamp", "Light bulb", "Outdoor light"],
        ["Garden hose", "Planter", "Pruning shears"],
        ["Frying pan", "Knife set", "Kettle"],
      ],
    ),
  },
};

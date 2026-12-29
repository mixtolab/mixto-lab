/**
 * The made-up company, of homeware and hardware: chains, brands, stores, channels, products and
 * people. No name is of a company, a brand, a place or a person copied from anywhere: they come
 * from lists written here. Emails use the reserved domain `.test`.
 */
import type { ResolvedConfig } from "./config";
import { rngFor } from "./rng";

export const CHAINS = ["Casa Lumbra", "Quorva", "Punto Velario"] as const;

export const BRANDS = [
  "Zarvelo",
  "Brisa Tarkán",
  "Ñimbo & Hijas",
  "Cobre Ulmen",
  "Aldaviento",
  "Peñón Mirlo",
] as const;

const CITIES = [
  ["Puerto Ilvar", "Costa Brumosa"],
  ["Villa Ordena", "Costa Brumosa"],
  ["Santa Orvela del Ñire", "Valle Largo"],
  ["Cerro Ulvarén", "Valle Largo"],
  ["Bahía Mostaza", "Archipiélago Gris"],
  ["Los Vermales de Oru", "Meseta Alta"],
  ["Nueva Tarkania", "Meseta Alta"],
] as const;

const STORE_PLACES = [
  "Alameda",
  "Mirador del Faro",
  "Galería Ñandú",
  "Paseo Cántaro",
  "Estación Vieja",
  "Plaza O'Varela",
  "Muelle 7",
  "Portal Aromo",
  "El Peñasco",
  "Tres Molinos",
] as const;

export interface Channel {
  readonly id: number;
  readonly name: string;
  readonly hasStore: boolean;
  readonly ticketDiscount: boolean;
  readonly returns: boolean;
  readonly creditNotes: boolean;
  readonly commissionPerMil: number;
  /** Local hours in which it sells, with the weight of each one. */
  readonly hours: readonly number[];
  /** Receipts of a normal day, per thousand of those of all stores together. */
  readonly sharePerMil: number;
}

const hourWeights = (weights: Record<number, number>): number[] =>
  Array.from({ length: 24 }, (_, hour) => weights[hour] ?? 0);

const STORE_HOURS = hourWeights({
  10: 4,
  11: 6,
  12: 9,
  13: 11,
  14: 9,
  15: 7,
  16: 8,
  17: 10,
  18: 13,
  19: 12,
  20: 8,
  21: 3,
});
/** Online sells at all hours, also in the hour the clock change repeats or skips. */
const ONLINE_HOURS = Array.from({ length: 24 }, (_, hour) =>
  hour < 7 ? 3 : hour < 12 ? 8 : hour < 19 ? 10 : 14,
);
const BUSINESS_HOURS = hourWeights({ 9: 5, 10: 9, 11: 9, 12: 5, 14: 6, 15: 8, 16: 7, 17: 3 });

/** The channels and the rules each one enforces. */
export const CHANNELS: readonly Channel[] = [
  {
    id: 1,
    name: "Tienda",
    hasStore: true,
    ticketDiscount: true,
    returns: true,
    creditNotes: true,
    commissionPerMil: 0,
    hours: STORE_HOURS,
    sharePerMil: 1000,
  },
  {
    id: 2,
    name: "Sitio propio",
    hasStore: false,
    ticketDiscount: true,
    returns: true,
    creditNotes: true,
    commissionPerMil: 0,
    hours: ONLINE_HOURS,
    sharePerMil: 180,
  },
  {
    id: 3,
    name: "Mercado de terceros",
    hasStore: false,
    ticketDiscount: false,
    returns: true,
    creditNotes: false,
    commissionPerMil: 145,
    hours: ONLINE_HOURS,
    sharePerMil: 90,
  },
  {
    id: 4,
    name: "Venta a empresas",
    hasStore: false,
    ticketDiscount: false,
    returns: false,
    creditNotes: true,
    commissionPerMil: 0,
    hours: BUSINESS_HOURS,
    sharePerMil: 15,
  },
];

export interface Store {
  readonly id: number;
  /** The code as text, with leading zeros. */
  readonly code: string;
  readonly name: string;
  readonly city: string;
  readonly region: string;
  readonly opens: number;
  readonly closes: number | null;
  readonly remodel: { readonly from: number; readonly to: number } | null;
  /** The chain from the start and, if it changed, from which day and to which. */
  readonly chain: number;
  readonly change: { readonly day: number; readonly chain: number } | null;
}

/** The days of the history, from the first, on which each thing of the stores happens. */
export const STORE_EVENTS = {
  laterOpening: 420,
  closing: 900,
  remodelFrom: 600,
  remodelTo: 645,
  firstChainChange: 730,
  secondChainChange: 1100,
} as const;

export function buildStores({ config, firstDay }: ResolvedConfig): Store[] {
  const count = config.size.stores;
  return Array.from({ length: count }, (_, index) => {
    const id = index + 1;
    const [city, region] = CITIES[index % CITIES.length] ?? CITIES[0];
    const place = STORE_PLACES[index % STORE_PLACES.length] ?? STORE_PLACES[0];
    const turn = Math.floor(index / STORE_PLACES.length);
    const chain = (index % CHAINS.length) + 1;
    const changes =
      id === 3 ? STORE_EVENTS.firstChainChange : id === 4 ? STORE_EVENTS.secondChainChange : null;
    return {
      id,
      code: String(id).padStart(3, "0"),
      name: turn === 0 ? place : `${place} ${turn + 1}`,
      city,
      region,
      opens: id === count ? firstDay + STORE_EVENTS.laterOpening : firstDay - 365 - id * 11,
      closes: id === count - 1 ? firstDay + STORE_EVENTS.closing : null,
      remodel:
        id === 2
          ? { from: firstDay + STORE_EVENTS.remodelFrom, to: firstDay + STORE_EVENTS.remodelTo }
          : null,
      chain,
      change:
        changes === null ? null : { day: firstDay + changes, chain: (chain % CHAINS.length) + 1 },
    };
  });
}

export function chainOn(store: Store, day: number): number {
  return store.change !== null && day >= store.change.day ? store.change.chain : store.chain;
}

/** Whether the store serves that day (holidays with closing are looked at apart). */
export function isOpen(store: Store, day: number): boolean {
  if (day < store.opens || (store.closes !== null && day > store.closes)) return false;
  return store.remodel === null || day < store.remodel.from || day > store.remodel.to;
}

const stripAccents = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "");

/** How the traffic system writes the name of a store: not like the stores table. */
export function trafficStoreName(store: Store): string {
  switch (store.id % 5) {
    case 0:
      return store.name.toUpperCase();
    case 1:
      return `${stripAccents(store.name)} - ${store.code}`;
    case 2:
      return `${store.name} `;
    case 3:
      return `TDA. ${stripAccents(store.name).toUpperCase()}`;
    default:
      return store.name.replace(" ", "  ").toLowerCase();
  }
}

/** How the budget spreadsheet writes the name of a chain. */
export const BUDGET_CHAIN_NAMES = ["CASA LUMBRA", "quorva ", "Pto. Velario"] as const;
export const BUDGET_BRAND_NAMES = [
  "ZARVELO",
  "Brisa Tarkan",
  "Ñimbo y Hijas",
  "cobre ulmen",
  "Aldaviento ",
  "PEÑÓN MIRLO",
] as const;

const DEPARTMENTS: Record<string, Record<string, readonly string[]>> = {
  Hogar: {
    Cocina: ["Ollas", "Sartenes", "Fuentes"],
    Baño: ["Toalleros", "Espejos", "Repisas"],
    Orden: ["Cajas", "Canastos"],
  },
  Ferretería: { Fijaciones: ["Tornillos", "Tarugos"], Herramientas: ["Martillos", "Llaves"] },
  Jardín: { Riego: ["Mangueras", "Regaderas"], Cultivo: ["Maceteros", "Sustratos"] },
};

export interface Subcategory {
  readonly id: number;
  readonly name: string;
  readonly category: string;
  readonly department: string;
}

export const SUBCATEGORIES: readonly Subcategory[] = Object.entries(DEPARTMENTS)
  .flatMap(([department, categories]) =>
    Object.entries(categories).flatMap(([category, names]) =>
      names.map((name) => ({ name, category, department })),
    ),
  )
  .map((entry, index) => ({ id: index + 1, ...entry }));

export const COLLECTIONS = [
  "Esencial",
  "Brisa de verano",
  "Invierno austral",
  "Línea Ñire",
  "Remate",
  "Edición faro",
] as const;

/** Names that break a badly made screen or export. They go in the first products. */
export const AWKWARD_NAMES = [
  'Olla "Ñandú" 100% acero',
  "Repisa O'Varela, pintada; medida única",
  "Caja con\nsalto de línea",
  "=SUMA(1;1) martillo",
  "<b>Foco</b> & pantalla",
  "Macetero 🚀 edición faro",
  "Tarugo \\ nylon_reforzado %_",
  "   Balde con espacios   ",
  "Manguera 庭 ürün déjà-vu",
  "Clavo\tcon tabulación",
] as const;

const ITEMS = ["Modelo", "Línea", "Serie", "Pieza", "Diseño"] as const;
const TRAITS = [
  "Faro",
  "Ventisca",
  "Roble",
  "Marea",
  "Cumbre",
  "Sendero",
  "Niebla",
  "Ámbar",
  "Junco",
  "Granito",
] as const;
const COLORS = ["Negro", "Azul niebla", "Verde musgo", "Arena", "rojo", "Gris  perla"] as const;
const SIZES = ["S", "M", "L", "XL"] as const;
/** The same size written another way in part of the catalog. */
const ODD_SIZES = ["s", "M ", "l", "Extra L"] as const;
const HARDWARE_SIZES = ["6 mm", "8 mm", "10 mm", "12,5 mm"] as const;

export interface Product {
  readonly id: number;
  readonly code: string;
  readonly name: string;
  readonly brand: number;
  readonly subcategory: number | null;
  /** In minimum units of the currency. */
  readonly price: number;
  readonly image: string | null;
  readonly description: string | null;
}

export interface Variant {
  readonly id: number;
  readonly product: number;
  readonly sku: string;
  readonly color: string | null;
  readonly size: string | null;
}

export interface Catalog {
  readonly products: readonly Product[];
  readonly variants: readonly Variant[];
}

export function buildCatalog({ config }: ResolvedConfig): Catalog {
  const products: Product[] = [];
  const variants: Variant[] = [];
  for (let id = 1; id <= config.size.products; id += 1) {
    const rng = rngFor(config.seed, "producto", id);
    // One in thirteen is left unclassified.
    const subcategory = id % 13 === 5 ? null : rng.pick(SUBCATEGORIES);
    const brand = (id % BRANDS.length) + 1;
    // The price is thought with two decimals and adjusted to those of the currency.
    const hundredths = rng.int(8, 250) * 100 - 10;
    const price = Math.trunc((hundredths * 10 ** config.currencyDecimals) / 100);
    products.push({
      id,
      code: `P-${String(id).padStart(5, "0")}`,
      name: AWKWARD_NAMES[id - 1] ?? `${rng.pick(ITEMS)} ${rng.pick(TRAITS)} ${rng.int(10, 999)}`,
      brand,
      subcategory: subcategory?.id ?? null,
      price,
      image: id % 11 === 3 ? null : `https://imagenes.ejemplo.test/productos/${id}.webp`,
      description: id % 7 === 2 ? null : id % 7 === 4 ? "" : `Pieza inventada número ${id}`,
    });
    const department = subcategory?.department;
    const sizes: readonly (string | null)[] =
      department === "Ferretería"
        ? HARDWARE_SIZES
        : department === "Jardín"
          ? [null]
          : id % 9 === 0
            ? ODD_SIZES
            : SIZES;
    const firstColor = rng.int(0, COLORS.length - 1);
    const colorCount = rng.int(1, 2);
    for (let c = 0; c < colorCount; c += 1) {
      const color = id % 19 === 0 ? null : (COLORS[(firstColor + c) % COLORS.length] ?? null);
      for (const size of sizes) {
        const variantId = variants.length + 1;
        variants.push({
          id: variantId,
          product: id,
          sku: `SKU-${String(variantId).padStart(7, "0")}`,
          color,
          size,
        });
      }
    }
  }
  return { products, variants };
}

export interface CollectionSpan {
  readonly product: number;
  readonly collection: number;
  readonly from: number;
  readonly to: number | null;
}

/** In which collection each product was and since when. Part of the catalog changes. */
export function buildCollectionSpans(resolved: ResolvedConfig): CollectionSpan[] {
  const { config, firstDay, lastDay } = resolved;
  const spans: CollectionSpan[] = [];
  for (let id = 1; id <= config.size.products; id += 1) {
    const rng = rngFor(config.seed, "coleccion", id);
    let collection = rng.int(1, COLLECTIONS.length);
    let from = firstDay;
    let change = firstDay + rng.int(120, 700);
    while (id % 3 === 0 && change <= lastDay) {
      spans.push({ product: id, collection, from, to: change - 1 });
      collection = (collection % COLLECTIONS.length) + 1;
      from = change;
      change += rng.int(180, 500);
    }
    spans.push({ product: id, collection, from, to: null });
  }
  return spans;
}

const GIVEN_NAMES = [
  "Ailén",
  "Teodo",
  "Ilda",
  "Baruc",
  "Ximena",
  "Nahir",
  "Odín",
  "Pía",
  "Galo",
  "Yaritza",
  "Ulises",
  "Maite",
  "Renzo",
  "Íngrid",
  "Fausto",
  "Amaru",
] as const;
/** Surnames assembled for this data: they are of nobody that was copied. */
const FAMILY_NAMES = [
  "Quorvane",
  "Zelmirat",
  "Ñanduvel",
  "Ostrelvia",
  "Vyrmelo",
  "Sotravén",
  "D'Arvexo",
  "Pelluvarde",
  "Brontaquil",
  "Olmedrix",
  "Zunvex-Orrel",
  "Castelvoro",
] as const;

export interface Person {
  readonly name: string;
  readonly email: string;
  readonly phone: string;
  readonly document: string;
  readonly birth: number;
}

/** A made-up person. The phone starts with 000, which is not a prefix of any country. */
export function inventPerson(seed: string, kind: string, id: number, day: number): Person {
  const rng = rngFor(seed, kind, id);
  const given = rng.pick(GIVEN_NAMES);
  const family = rng.pick(FAMILY_NAMES);
  const slug = stripAccents(`${given}.${family}`)
    .toLowerCase()
    .replace(/[^a-z.]/g, "");
  return {
    name: `${given} ${family}`,
    email: `${slug}.${kind}${id}@ejemplo.test`,
    phone: `+000 ${rng.int(100, 999)} ${rng.int(1000, 9999)}`,
    document: `DOC-${rng.pick(["A", "B", "C", "D"])}-${String(id).padStart(7, "0")}`,
    birth: day - rng.int(18 * 365, 75 * 365),
  };
}

export const EMPLOYEES_PER_STORE = 6;

export function employeeIdOf(store: number, position: number): number {
  return (store - 1) * EMPLOYEES_PER_STORE + position + 1;
}

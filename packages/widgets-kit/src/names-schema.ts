/**
 * The schema of how names look (ADR 0311), for the definition of each widget that shows them. It
 * carries Zod: only `index.ts` imports it.
 */
import type { LocalizedText } from "@mixto/widgets";
import { z } from "zod";
import { ACCENTS } from "./choices";
import { GLYPHS, type GlyphChoice, MAX_NAME_LENGTH, MAX_NAMES } from "./names";

const t = (es: string, en: string): LocalizedText => ({ es, en });

export const GLYPH = z.enum(GLYPHS).nullable().default(null);

export const LOOKS = z
  .array(
    z.strictObject({
      value: z.string().min(1).max(MAX_NAME_LENGTH),
      icon: GLYPH,
      accent: z.enum(ACCENTS).default("chart1"),
    }),
  )
  .max(MAX_NAMES)
  .default([]);

/** The labels of the option `path`, which is a `LOOKS`. */
export const looksLabels = (path: string): Record<string, LocalizedText> => ({
  [path]: t("Cómo se ve cada nombre", "How each name looks"),
  [`${path}.*.value`]: t("Nombre, como viene en los datos", "Name, as it comes in the data"),
  [`${path}.*.icon`]: t("Ícono (vacío: sus iniciales)", "Icon (empty: its initials)"),
  [`${path}.*.accent`]: t("Color", "Color"),
});

export const ACCENT_VALUE_LABELS: Record<(typeof ACCENTS)[number], LocalizedText> = {
  chart1: t("Color 1 de la paleta", "Palette color 1"),
  chart2: t("Color 2 de la paleta", "Palette color 2"),
  chart3: t("Color 3 de la paleta", "Palette color 3"),
  chart4: t("Color 4 de la paleta", "Palette color 4"),
  chart5: t("Color 5 de la paleta", "Palette color 5"),
  chart6: t("Color 6 de la paleta", "Palette color 6"),
};

export const GLYPH_VALUE_LABELS: Record<GlyphChoice, LocalizedText> = {
  store: t("Tienda", "Store"),
  building: t("Edificio", "Building"),
  house: t("Casa", "House"),
  factory: t("Fábrica", "Factory"),
  truck: t("Camión", "Truck"),
  globe: t("Mundo", "Globe"),
  pin: t("Lugar", "Place"),
  waves: t("Olas", "Waves"),
  mountain: t("Montaña", "Mountain"),
  sun: t("Sol", "Sun"),
  snow: t("Nieve", "Snow"),
  leaf: t("Hoja", "Leaf"),
  sprout: t("Brote", "Sprout"),
  hammer: t("Martillo", "Hammer"),
  pot: t("Olla", "Pot"),
  lamp: t("Lámpara", "Lamp"),
  shirt: t("Polera", "Shirt"),
  package: t("Paquete", "Package"),
  cart: t("Carro", "Cart"),
  tag: t("Etiqueta", "Tag"),
  phone: t("Teléfono", "Phone"),
  headset: t("Audífonos", "Headset"),
  users: t("Personas", "People"),
  briefcase: t("Maletín", "Briefcase"),
  heart: t("Corazón", "Heart"),
  money: t("Dinero", "Money"),
  wallet: t("Billetera", "Wallet"),
  receipt: t("Boleta", "Receipt"),
  percent: t("Porcentaje", "Percent"),
  target: t("Meta", "Target"),
  calendar: t("Calendario", "Calendar"),
  chart: t("Gráfico", "Chart"),
};

/** The labels of the values of the option `path`, which is a `LOOKS`. */
export const looksValueLabels = (path: string) => ({
  [`${path}.*.icon`]: GLYPH_VALUE_LABELS,
  [`${path}.*.accent`]: ACCENT_VALUE_LABELS,
});

/**
 * What applies to a saved page, outside its document (ADR 0159): the caps of its details and of its
 * versions. The app and the database use the same numbers.
 */
export const PAGE_TITLE_NAME_MAX_LENGTH = 200;
export const PAGE_SLUG_MAX_LENGTH = 80;
export const PAGE_FOLDER_MAX_LENGTH = 300;
/**
 * The icons a page can take (ADR 0306), by the name of their drawing. The database only checks the
 * shape of the name: adding one here needs no migration, and one that is taken away reads as none.
 */
export const PAGE_ICONS = [
  "trending-up",
  "chart-column",
  "chart-pie",
  "table",
  "gauge",
  "target",
  "percent",
  "wallet",
  "receipt",
  "tag",
  "shopping-cart",
  "store",
  "package",
  "boxes",
  "truck",
  "factory",
  "users",
  "briefcase",
  "megaphone",
  "headset",
  "heart",
  "calendar",
  "clock",
  "map-pin",
  "globe",
] as const;
export type PageIcon = (typeof PAGE_ICONS)[number];
export const pageIconOf = (value: string | null): PageIcon | undefined =>
  PAGE_ICONS.find((icon) => icon === value);
export const PAGE_NOTE_MAX_LENGTH = 500;
/** Lowercase letters, numbers and single hyphens in between: it goes in the web address. */
export const PAGE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

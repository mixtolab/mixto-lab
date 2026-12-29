/**
 * Secciones de la navegación principal. Es una lista de datos, no pantallas escritas a mano:
 * cada sección dice qué permiso pide, y el armazón muestra solo las que la persona puede usar.
 * Las fases siguientes suman secciones aquí (datos, analista).
 */
import type { PERMISSIONS, Permission } from "@mixto/core";

/** Permisos que se preguntan sobre el espacio completo: los que pueden abrir una sección. */
export type WorkspacePermission = {
  [P in Permission]: (typeof PERMISSIONS)[P]["on"] extends "workspace" ? P : never;
}[Permission];

/**
 * Permisos con que se decide si una sección aparece. Los de un objeto (consultas, conexiones)
 * se preguntan por el conjunto: "¿puede crear o listar alguno?".
 */
export type NavPermission = Permission;

export type NavIcon = "home" | "pages" | "connections" | "datasets" | "models" | "settings";

export interface NavSection {
  id: "home" | "pages" | "connections" | "datasets" | "models" | "settings";
  /** Clave del texto dentro de `nav.*` en los mensajes. */
  label: "home" | "pages" | "connections" | "datasets" | "models" | "settings";
  icon: NavIcon;
  /** Ruta dentro del espacio, sin el prefijo `/w/[slug]`. */
  path: string;
  /** Basta con uno de estos permisos para ver la sección. Vacío: la ve todo miembro. */
  anyOf: readonly NavPermission[];
}

export interface NavItem {
  id: NavSection["id"];
  label: NavSection["label"];
  icon: NavIcon;
  href: string;
  /** Prefijo que marca la sección como activa; el inicio solo calza exacto. */
  match: { href: string; exact: boolean };
}

/** Permisos que abren la sección de ajustes: basta con uno de ellos. */
export const SETTINGS_PERMISSIONS = [
  "workspace.configure",
  "member.manage",
  "appearance.edit",
  "audit.view",
] as const satisfies readonly WorkspacePermission[];

export const NAV_SECTIONS: readonly NavSection[] = [
  { id: "home", label: "home", icon: "home", path: "", anyOf: [] },
  { id: "pages", label: "pages", icon: "pages", path: "/pages", anyOf: ["page.view"] },
  {
    id: "connections",
    label: "connections",
    icon: "connections",
    path: "/connections",
    anyOf: ["connection.manage"],
  },
  { id: "datasets", label: "datasets", icon: "datasets", path: "/datasets", anyOf: ["query.edit"] },
  { id: "models", label: "models", icon: "models", path: "/models", anyOf: ["query.edit"] },
  {
    id: "settings",
    label: "settings",
    icon: "settings",
    path: "/settings",
    anyOf: SETTINGS_PERMISSIONS,
  },
];

export function workspaceHref(slug: string, path = ""): string {
  return `/w/${encodeURIComponent(slug)}${path}`;
}

/** El slug del espacio en una ruta `/w/[slug]/...`, o nada si la ruta no es de un espacio. */
export function workspaceSlugFromPath(pathname: string | null | undefined): string | null {
  const encoded = pathname ? /^\/w\/([^/]+)/.exec(pathname)?.[1] : undefined;
  if (!encoded) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

/** Secciones que ve una persona en un espacio, según lo que su rol le permite. */
export function buildNav(
  slug: string,
  allowed: (permission: NavPermission) => boolean,
  sections: readonly NavSection[] = NAV_SECTIONS,
): NavItem[] {
  return sections
    .filter((s) => s.anyOf.length === 0 || s.anyOf.some((p) => allowed(p)))
    .map((s) => {
      const href = workspaceHref(slug, s.path);
      return {
        id: s.id,
        label: s.label,
        icon: s.icon,
        href,
        match: { href, exact: s.path === "" },
      };
    });
}

export function isActive(item: NavItem, pathname: string): boolean {
  const { href, exact } = item.match;
  return exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
}

/** Secciones de ajustes. */
export interface SettingsTab {
  id: "general" | "members" | "appearance" | "agents" | "audit";
  permission: WorkspacePermission;
}

export const SETTINGS_TABS: readonly SettingsTab[] = [
  { id: "general", permission: "workspace.configure" },
  { id: "members", permission: "member.manage" },
  { id: "appearance", permission: "appearance.edit" },
  { id: "agents", permission: "agent.configure" },
  { id: "audit", permission: "audit.view" },
];

export function settingsTabs(
  slug: string,
  allowed: (permission: WorkspacePermission) => boolean,
): { id: SettingsTab["id"]; href: string }[] {
  return SETTINGS_TABS.filter((tab) => allowed(tab.permission)).map((tab) => ({
    id: tab.id,
    href: workspaceHref(slug, `/settings/${tab.id}`),
  }));
}

/** One place of the phone's bottom bar: a section, or a menu with several. */
export type PhoneEntry =
  | { kind: "link"; item: NavItem }
  | { kind: "menu"; id: "data" | "more"; items: NavItem[] };

const PHONE_DIRECT: readonly NavSection["id"][] = ["home", "pages"];
const PHONE_DATA: readonly NavSection["id"][] = ["connections", "datasets", "models"];

/**
 * The bottom bar holds at most four places (ADR 0296): home, pages, the data sections together
 * and the rest under «More». Sections the person may not see leave no place behind, and a data
 * group of one is just that section.
 */
export function phoneNav(items: readonly NavItem[]): PhoneEntry[] {
  const link = (item: NavItem): PhoneEntry => ({ kind: "link", item });
  const data = items.filter((item) => PHONE_DATA.includes(item.id));
  const rest = items.filter(
    (item) => !PHONE_DIRECT.includes(item.id) && !PHONE_DATA.includes(item.id),
  );
  return [
    ...items.filter((item) => PHONE_DIRECT.includes(item.id)).map(link),
    ...(data.length > 1 ? [{ kind: "menu", id: "data", items: data } as const] : data.map(link)),
    ...(rest.length > 0 ? [{ kind: "menu", id: "more", items: rest } as const] : []),
  ];
}

/**
 * The phone's bar has no list of published pages, so there «Pages» is also where one is looked at
 * (`/w/[slug]/p/...`). The sidebar marks the page itself.
 */
export function isPhoneActive(item: NavItem, pathname: string): boolean {
  if (item.id === "pages" && pathname.startsWith(item.match.href.replace(/\/pages$/, "/p/"))) {
    return true;
  }
  return isActive(item, pathname);
}

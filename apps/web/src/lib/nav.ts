/**
 * Sections of the main navigation. It is a data list, not hand-written screens: each section says
 * which permission it asks for, and the shell shows only those the person can use. The following
 * phases add sections here (data, analyst).
 */
import type { PERMISSIONS, Permission } from "@mixto/core";

/** Permissions asked about the whole workspace: those that can open a section. */
export type WorkspacePermission = {
  [P in Permission]: (typeof PERMISSIONS)[P]["on"] extends "workspace" ? P : never;
}[Permission];

/**
 * Permissions that decide whether a section appears. Those of an object (queries, connections) are
 * asked for the set: "can they create or list any?".
 */
export type NavPermission = Permission;

export type NavIcon = "home" | "pages" | "connections" | "datasets" | "models" | "settings";

export interface NavSection {
  id: "home" | "pages" | "connections" | "datasets" | "models" | "settings";
  /** Key of the text inside `nav.*` in the messages. */
  label: "home" | "pages" | "connections" | "datasets" | "models" | "settings";
  icon: NavIcon;
  /** Path inside the workspace, without the `/w/[slug]` prefix. */
  path: string;
  /** One of these permissions is enough to see the section. Empty: every member sees it. */
  anyOf: readonly NavPermission[];
}

export interface NavItem {
  id: NavSection["id"];
  label: NavSection["label"];
  icon: NavIcon;
  href: string;
  /** Prefix that marks the section as active; home only matches exactly. */
  match: { href: string; exact: boolean };
}

/** Permissions that open the settings section: one of them is enough. */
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

/** The workspace slug in a `/w/[slug]/...` path, or nothing if the path is not of a workspace. */
export function workspaceSlugFromPath(pathname: string | null | undefined): string | null {
  const encoded = pathname ? /^\/w\/([^/]+)/.exec(pathname)?.[1] : undefined;
  if (!encoded) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

/** Sections a person sees in a workspace, according to what their role allows them. */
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

/** Settings sections. */
export interface SettingsTab {
  id: "general" | "members" | "appearance" | "agents" | "analyst" | "audit";
  permission: WorkspacePermission;
}

export const SETTINGS_TABS: readonly SettingsTab[] = [
  { id: "general", permission: "workspace.configure" },
  { id: "members", permission: "member.manage" },
  { id: "appearance", permission: "appearance.edit" },
  { id: "agents", permission: "agent.configure" },
  { id: "analyst", permission: "agent.configure" },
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

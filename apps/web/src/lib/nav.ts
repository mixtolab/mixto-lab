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
    // What is each person's is there too, so there is always something to open (ADR 0382).
    anyOf: [],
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

/** A section of Settings: of the person, who always has it, or of the workspace, by permission. */
export interface SettingsSection {
  id:
    | "account"
    | "preferences"
    | "sessions"
    | "general"
    | "members"
    | "appearance"
    | "agents"
    | "analyst"
    | "sign-in"
    | "audit";
  /** Key of its name in the messages. */
  title:
    | "account.title"
    | "account.preferences.title"
    | "account.sessions.title"
    | `settings.${"general" | "members" | "signIn" | "appearance" | "agents" | "analyst" | "audit"}.title`;
  /** Null: it belongs to whoever is looking, in any workspace (ADR 0382). */
  permission: WorkspacePermission | null;
}

/** In the order they are listed: first the person's, then the workspace's. */
export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: "account", title: "account.title", permission: null },
  { id: "preferences", title: "account.preferences.title", permission: null },
  { id: "sessions", title: "account.sessions.title", permission: null },
  { id: "general", title: "settings.general.title", permission: "workspace.configure" },
  { id: "members", title: "settings.members.title", permission: "member.manage" },
  { id: "sign-in", title: "settings.signIn.title", permission: "workspace.own" },
  { id: "appearance", title: "settings.appearance.title", permission: "appearance.edit" },
  { id: "agents", title: "settings.agents.title", permission: "agent.configure" },
  { id: "analyst", title: "settings.analyst.title", permission: "agent.configure" },
  { id: "audit", title: "settings.audit.title", permission: "audit.view" },
];

export function settingsHref(slug: string, id?: SettingsSection["id"]): string {
  return workspaceHref(slug, id ? `/settings/${id}` : "/settings");
}

export interface SettingsLink {
  id: SettingsSection["id"];
  title: SettingsSection["title"];
  href: string;
}

/** The sections a person sees: all of their own, and those of the workspace their role allows. */
export function settingsLinks(
  slug: string,
  allowed: (permission: WorkspacePermission) => boolean,
): { person: SettingsLink[]; workspace: SettingsLink[] } {
  const links = (sections: readonly SettingsSection[]) =>
    sections.map(({ id, title }) => ({ id, title, href: settingsHref(slug, id) }));
  return {
    person: links(SETTINGS_SECTIONS.filter((section) => section.permission === null)),
    workspace: links(
      SETTINGS_SECTIONS.filter(
        (section) => section.permission !== null && allowed(section.permission),
      ),
    ),
  };
}

/** One place of the phone's bottom bar: a section, or the menu of the data ones. */
export type PhoneEntry =
  | { kind: "link"; item: NavItem }
  | { kind: "menu"; id: "data"; items: NavItem[] };

const PHONE_FIRST: readonly NavSection["id"][] = ["home", "pages"];
const PHONE_DATA: readonly NavSection["id"][] = ["connections", "datasets", "models"];

/**
 * The bottom bar holds at most four places (ADR 0296): home, pages, the data sections together and
 * Settings (ADR 0382). Sections the person may not see leave no place behind, and a data group of
 * one is just that section.
 */
export function phoneNav(items: readonly NavItem[]): PhoneEntry[] {
  const link = (item: NavItem): PhoneEntry => ({ kind: "link", item });
  const first = items.filter((item) => PHONE_FIRST.includes(item.id));
  const data = items.filter((item) => PHONE_DATA.includes(item.id));
  const last = items.filter((item) => !first.includes(item) && !data.includes(item));
  return [
    ...first.map(link),
    ...(data.length > 1 ? [{ kind: "menu", id: "data", items: data } as const] : data.map(link)),
    ...last.map(link),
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

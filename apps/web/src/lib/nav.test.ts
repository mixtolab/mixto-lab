import { describe, expect, it } from "vitest";
import {
  buildNav,
  isActive,
  isPhoneActive,
  phoneNav,
  SETTINGS_PERMISSIONS,
  settingsTabs,
  workspaceHref,
  workspaceSlugFromPath,
} from "./nav";

describe("navegación según permisos", () => {
  it("todo miembro ve el inicio; ajustes solo con un permiso de ajustes", () => {
    expect(buildNav("huerto", () => false).map((i) => i.id)).toEqual(["home"]);
    for (const permission of SETTINGS_PERMISSIONS) {
      const ids = buildNav("huerto", (p) => p === permission).map((i) => i.id);
      expect(ids).toEqual(["home", "settings"]);
    }
  });

  it("los datasets los ven quienes pueden editar consultas", () => {
    const ids = (allowed: (p: string) => boolean) => buildNav("huerto", allowed).map((i) => i.id);
    expect(ids((p) => p === "query.edit")).toEqual(["home", "datasets", "models"]);
    expect(ids(() => false)).toEqual(["home"]);
  });

  it("las páginas las ve quien puede ver páginas", () => {
    const ids = buildNav("huerto", (p) => p === "page.view").map((i) => i.id);
    expect(ids).toEqual(["home", "pages"]);
  });

  it("las conexiones solo las ve quien puede administrarlas", () => {
    const ids = (allowed: (p: string) => boolean) => buildNav("huerto", allowed).map((i) => i.id);
    expect(ids((p) => p === "connection.manage")).toEqual(["home", "connections"]);
    expect(ids((p) => p === "member.manage")).toEqual(["home", "settings"]);
    expect(ids(() => true)).toEqual([
      "home",
      "pages",
      "connections",
      "datasets",
      "models",
      "settings",
    ]);
  });

  it("arma las rutas dentro del espacio", () => {
    const items = buildNav("huerto-norte", () => true);
    const byId = (id: string) => items.find((item) => item.id === id);
    expect(byId("home")?.href).toBe("/w/huerto-norte");
    expect(byId("pages")?.href).toBe("/w/huerto-norte/pages");
    expect(byId("connections")?.href).toBe("/w/huerto-norte/connections");
    expect(byId("datasets")?.href).toBe("/w/huerto-norte/datasets");
    expect(byId("settings")?.href).toBe("/w/huerto-norte/settings");
    expect(workspaceHref("a b")).toBe("/w/a%20b");
  });

  it("marca activa la sección de la ruta actual", () => {
    const items = buildNav("huerto", () => true);
    const home = items.find((item) => item.id === "home");
    const datasets = items.find((item) => item.id === "datasets");
    const settings = items.find((item) => item.id === "settings");
    const connections = items.find((item) => item.id === "connections");
    if (!home || !datasets || !settings || !connections) throw new Error("missing sections");
    expect(isActive(connections, "/w/huerto/connections/abc")).toBe(true);
    expect(isActive(connections, "/w/huerto/settings")).toBe(false);
    expect(isActive(datasets, "/w/huerto/datasets/abc")).toBe(true);
    expect(isActive(datasets, "/w/huerto/datasetsx")).toBe(false);
    expect(isActive(home, "/w/huerto")).toBe(true);
    expect(isActive(home, "/w/huerto/settings")).toBe(false);
    expect(isActive(settings, "/w/huerto/settings/members")).toBe(true);
    expect(isActive(settings, "/w/huerto/settingsx")).toBe(false);
  });

  it("saca el espacio de una ruta, y nada de lo que no es de un espacio", () => {
    expect(workspaceSlugFromPath("/w/huerto")).toBe("huerto");
    expect(workspaceSlugFromPath("/w/huerto-norte/settings/members")).toBe("huerto-norte");
    expect(workspaceSlugFromPath(workspaceHref("a b"))).toBe("a b");
    for (const other of ["/", "/login", "/w", "/w/", "/wx/huerto", "/invite/w/huerto", null]) {
      expect(workspaceSlugFromPath(other)).toBeNull();
    }
    expect(workspaceSlugFromPath("/w/%E0%A4%A")).toBeNull();
  });
});

describe("pestaña de auditoría", () => {
  it("solo la ven quienes pueden ver la auditoría", () => {
    const ids = (allowed: (p: string) => boolean) =>
      settingsTabs("huerto", allowed).map((x) => x.id);
    expect(ids((p) => p === "audit.view")).toEqual(["audit"]);
    expect(ids((p) => p === "member.manage")).toEqual(["members"]);
  });
});

describe("the phone's bottom bar", () => {
  const places = (allowed: (permission: string) => boolean) =>
    phoneNav(buildNav("acme", allowed)).map((entry) =>
      entry.kind === "link" ? entry.item.id : [entry.id, ...entry.items.map((item) => item.id)],
    );

  it("puts the data sections together and the rest under more", () => {
    expect(places(() => true)).toEqual([
      "home",
      "pages",
      ["data", "connections", "datasets", "models"],
      ["more", "settings"],
    ]);
  });

  it("links a lone data section and leaves no empty place", () => {
    expect(places((permission) => permission === "connection.manage")).toEqual([
      "home",
      "connections",
    ]);
    expect(places(() => false)).toEqual(["home"]);
  });

  it("marks «Pages» while looking at a published page", () => {
    const pages = buildNav("acme", () => true).find((item) => item.id === "pages");
    if (!pages) throw new Error("no pages section");
    expect(isPhoneActive(pages, "/w/acme/p/weekly")).toBe(true);
    expect(isPhoneActive(pages, "/w/acme/pages")).toBe(true);
    expect(isPhoneActive(pages, "/w/acme/datasets")).toBe(false);
    expect(isActive(pages, "/w/acme/p/weekly")).toBe(false);
  });
});

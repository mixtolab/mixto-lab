import { describe, expect, it } from "vitest";
import {
  buildNav,
  isActive,
  isPhoneActive,
  isWorkbench,
  settingsLinks,
  workspaceHref,
  workspaceSlugFromPath,
} from "./nav";

describe("navegación según permisos", () => {
  it("every member has the home and Settings: what is theirs is there (ADR 0382)", () => {
    expect(buildNav("huerto", () => false).map((i) => i.id)).toEqual(["home", "settings"]);
  });

  it("the data is seen by whoever uses it and by whoever connects sources (ADR 0393)", () => {
    const ids = (allowed: (p: string) => boolean) => buildNav("huerto", allowed).map((i) => i.id);
    expect(ids((p) => p === "query.use")).toEqual(["home", "data", "settings"]);
    expect(ids((p) => p === "connection.manage")).toEqual(["home", "data", "settings"]);
    expect(ids((p) => p === "member.manage")).toEqual(["home", "settings"]);
    expect(ids(() => false)).toEqual(["home", "settings"]);
    // The bar of the phone has a place for each one, and no more than these fit (ADR 0296).
    expect(ids(() => true)).toEqual(["home", "pages", "data", "settings"]);
  });

  it("las páginas las ve quien puede ver páginas", () => {
    const ids = buildNav("huerto", (p) => p === "page.view").map((i) => i.id);
    expect(ids).toEqual(["home", "pages", "settings"]);
  });

  it("arma las rutas dentro del espacio", () => {
    const items = buildNav("huerto-norte", () => true);
    const byId = (id: string) => items.find((item) => item.id === id);
    expect(byId("home")?.href).toBe("/w/huerto-norte");
    expect(byId("pages")?.href).toBe("/w/huerto-norte/pages");
    expect(byId("data")?.href).toBe("/w/huerto-norte/data");
    expect(byId("settings")?.href).toBe("/w/huerto-norte/settings");
    expect(workspaceHref("a b")).toBe("/w/a%20b");
  });

  it("marca activa la sección de la ruta actual", () => {
    const items = buildNav("huerto", () => true);
    const home = items.find((item) => item.id === "home");
    const data = items.find((item) => item.id === "data");
    const settings = items.find((item) => item.id === "settings");
    if (!home || !data || !settings) throw new Error("missing sections");
    // Each table, model and source keeps its address, and is part of the data.
    for (const path of ["data", "datasets/abc", "models/abc", "connections/abc"]) {
      expect(isActive(data, `/w/huerto/${path}`)).toBe(true);
    }
    expect(isActive(data, "/w/huerto/settings")).toBe(false);
    expect(isActive(data, "/w/huerto/datasetsx")).toBe(false);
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

describe("the sections of Settings (ADR 0382)", () => {
  const ids = (allowed: (p: string) => boolean) => {
    const { person, workspace } = settingsLinks("huerto", allowed);
    return [person.map((link) => link.id), workspace.map((link) => link.id)];
  };
  const OWN = ["account", "preferences", "sessions"];

  it("the person's are for everybody, and the workspace's go by the permission of each one", () => {
    expect(ids(() => false)).toEqual([OWN, []]);
    expect(ids((p) => p === "audit.view")).toEqual([OWN, ["audit"]]);
    expect(ids((p) => p === "member.manage")).toEqual([OWN, ["members"]]);
    // What people sign in with belongs to the owner, and not to whoever manages members (ADR 0383).
    expect(ids((p) => p === "workspace.own")).toEqual([OWN, ["sign-in"]]);
    expect(ids((p) => p === "agent.configure")).toEqual([OWN, ["agents", "analyst"]]);
    expect(ids(() => true)).toEqual([
      OWN,
      ["general", "members", "sign-in", "appearance", "agents", "analyst", "audit"],
    ]);
  });

  it("the addresses of the workspace's are the ones they already had", () => {
    expect(settingsLinks("huerto", () => true).workspace.map((link) => link.href)).toEqual(
      ["general", "members", "sign-in", "appearance", "agents", "analyst", "audit"].map(
        (id) => `/w/huerto/settings/${id}`,
      ),
    );
  });
});

describe("the phone's bottom bar", () => {
  it("marks «Pages» while looking at a published page", () => {
    const pages = buildNav("acme", () => true).find((item) => item.id === "pages");
    if (!pages) throw new Error("no pages section");
    expect(isPhoneActive(pages, "/w/acme/p/weekly")).toBe(true);
    expect(isPhoneActive(pages, "/w/acme/pages")).toBe(true);
    expect(isPhoneActive(pages, "/w/acme/datasets")).toBe(false);
    expect(isActive(pages, "/w/acme/p/weekly")).toBe(false);
  });
});

describe("the screens that take the whole room", () => {
  it("a page, a table and a model being built", () => {
    for (const place of ["pages", "datasets", "models"]) {
      expect(isWorkbench(`/w/orchard/${place}/0190f0c4-0000-7000-8000-000000000001`)).toBe(true);
    }
    for (const path of [
      "/w/orchard/pages",
      "/w/orchard/pages/new",
      "/w/orchard/pages/0190f0c4-0000-7000-8000-000000000001/access",
      "/w/orchard/p/harvest",
      "/w/orchard/datasets",
      "/w/orchard/datasets/new",
      "/w/orchard/models",
      "/w/orchard",
      "/",
    ]) {
      expect(isWorkbench(path), path).toBe(false);
    }
  });
});

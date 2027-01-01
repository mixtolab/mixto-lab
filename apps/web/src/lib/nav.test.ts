import { describe, expect, it } from "vitest";
import {
  buildNav,
  isActive,
  isPhoneActive,
  phoneNav,
  settingsLinks,
  workspaceHref,
  workspaceSlugFromPath,
} from "./nav";

describe("navegación según permisos", () => {
  it("every member has the home and Settings: what is theirs is there (ADR 0382)", () => {
    expect(buildNav("huerto", () => false).map((i) => i.id)).toEqual(["home", "settings"]);
  });

  it("los datasets los ven quienes pueden editar consultas", () => {
    const ids = (allowed: (p: string) => boolean) => buildNav("huerto", allowed).map((i) => i.id);
    expect(ids((p) => p === "query.edit")).toEqual(["home", "datasets", "models", "settings"]);
    expect(ids(() => false)).toEqual(["home", "settings"]);
  });

  it("las páginas las ve quien puede ver páginas", () => {
    const ids = buildNav("huerto", (p) => p === "page.view").map((i) => i.id);
    expect(ids).toEqual(["home", "pages", "settings"]);
  });

  it("las conexiones solo las ve quien puede administrarlas", () => {
    const ids = (allowed: (p: string) => boolean) => buildNav("huerto", allowed).map((i) => i.id);
    expect(ids((p) => p === "connection.manage")).toEqual(["home", "connections", "settings"]);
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
  const places = (allowed: (permission: string) => boolean) =>
    phoneNav(buildNav("acme", allowed)).map((entry) =>
      entry.kind === "link" ? entry.item.id : [entry.id, ...entry.items.map((item) => item.id)],
    );

  it("puts the data sections together and goes straight to Settings", () => {
    expect(places(() => true)).toEqual([
      "home",
      "pages",
      ["data", "connections", "datasets", "models"],
      "settings",
    ]);
  });

  it("links a lone data section and leaves no empty place", () => {
    expect(places((permission) => permission === "connection.manage")).toEqual([
      "home",
      "connections",
      "settings",
    ]);
    expect(places(() => false)).toEqual(["home", "settings"]);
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

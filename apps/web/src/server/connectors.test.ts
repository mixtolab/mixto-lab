import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildConnectorRegistry, getConnectorRegistry } from "./connectors";
import { INSTALLED_CONNECTORS } from "./connectors.generated";

const PACKAGES = resolve(__dirname, "../../../../packages");

/** The `packages/connector-*` packages of the repo that are not the template. */
function connectorPackagesOnDisk(): string[] {
  return readdirSync(PACKAGES)
    .filter((dir) => dir.startsWith("connector-"))
    .flatMap((dir) => {
      const pkg: { name: string; mixto?: { template?: boolean } } = JSON.parse(
        readFileSync(resolve(PACKAGES, dir, "package.json"), "utf8"),
      );
      return pkg.mixto?.template === true ? [] : [pkg.name];
    })
    .sort();
}

describe("los conectores instalados", () => {
  it("son los paquetes packages/connector-* del repo, sin que nadie los liste", () => {
    expect(INSTALLED_CONNECTORS.map((entry) => entry.package)).toEqual(connectorPackagesOnDisk());
    expect(INSTALLED_CONNECTORS.length).toBeGreaterThanOrEqual(4);
  });

  it("el registro tiene los de cada paquete, y los de hoy están", () => {
    const ids = [...getConnectorRegistry().list()].map((manifest) => manifest.id).sort();
    expect(ids.length).toBeGreaterThanOrEqual(INSTALLED_CONNECTORS.length);
    for (const id of ["bigquery", "files", "http-json", "mariadb", "mysql", "postgres"]) {
      expect(ids).toContain(id);
    }
  });

  it("un paquete puede traer varios; una lista vacía es un error que lo nombra", () => {
    const base = buildConnectorRegistry().require("postgres");
    const entry = (ids: readonly string[]) => ({
      package: "@mixto/connector-doble",
      factory: "createDoble",
      exports: {
        createDoble: () => ids.map((id) => ({ ...base, manifest: { ...base.manifest, id } })),
      },
    });
    const registry = buildConnectorRegistry([entry(["uno", "dos"])]);
    expect([...registry.list()].map((manifest) => manifest.id).sort()).toEqual(["dos", "uno"]);
    expect(() => buildConnectorRegistry([entry(["uno", "uno"])])).toThrow(/repite el id "uno"/);
    expect(() => buildConnectorRegistry([entry([])])).toThrow(
      /@mixto\/connector-doble: la función "createDoble" no creó ningún conector/,
    );
  });

  it("dos paquetes con el mismo id: error que nombra a los dos, no uno que pisa al otro", () => {
    const first = INSTALLED_CONNECTORS[0];
    if (first === undefined) throw new Error("no hay conectores");
    // The same connector under another package name repeats its id.
    expect(() =>
      buildConnectorRegistry([first, { ...first, package: "@mixto/connector-copia" }]),
    ).toThrow(new RegExp(`@mixto/connector-copia repite el id ".+", que ya usa ${first.package}`));
  });

  it("un paquete cuya función no existe: error que nombra el paquete", () => {
    expect(() =>
      buildConnectorRegistry([
        { package: "@mixto/connector-roto", factory: "createRoto", exports: {} },
      ]),
    ).toThrow(/@mixto\/connector-roto no exporta la función "createRoto"/);
  });
});

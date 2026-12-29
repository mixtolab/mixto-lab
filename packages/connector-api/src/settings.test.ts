/**
 * The exact address that comes from joining the service address with a path (ADR 0155), and that an
 * encoded path does not go up a folder (ADR 0156). The rest that join rejects is tested in
 * `connector.test.ts`, "a dónde puede llegar una petición".
 */
import { posix } from "node:path";
import { assertFieldValues, sourceErrorClass } from "@mixto/connectors";
import { CLIMBING_NAMES } from "@mixto/source-kit/testing/climbing-names";
import { describe, expect, it } from "vitest";
import { API_MANIFEST } from "./manifest";
import { type ApiConfig, serviceUrl, settingsOf } from "./settings";

/** The service address as it is left on reading a connection's data. */
function baseOf(baseUrl: string): URL {
  const config = assertFieldValues(API_MANIFEST.config.fields, {
    baseUrl,
    authType: "none",
  }) as ApiConfig;
  return settingsOf(config).base;
}

const HOST = "https://servicio.example.test";

/** [case, service address, path, exact address asked]. */
const JOINS = [
  ["base sin ruta", HOST, "/items", `${HOST}/items`],
  ["base sin ruta, escrita con barra", `${HOST}/`, "/items", `${HOST}/items`],
  ["base con ruta sin barra final", `${HOST}/api`, "/items", `${HOST}/api/items`],
  ["base con barra final", `${HOST}/api/`, "/items", `${HOST}/api/items`],
  ["base con varias barras finales", `${HOST}/api///`, "/items", `${HOST}/api/items`],
  ["base que es solo barras", `${HOST}//`, "/items", `${HOST}/items`],
  ["ruta / sobre una base sin ruta", HOST, "/", `${HOST}/`],
  ["ruta / sobre una base con ruta", `${HOST}/api`, "/", `${HOST}/api/`],
  ["ruta / sobre una base con barra final", `${HOST}/api/`, "/", `${HOST}/api/`],
  ["ruta que termina en barra", `${HOST}/api/`, "/items/", `${HOST}/api/items/`],
  // What is inside is not touched: it is what whoever configured typed.
  ["base con // al principio de su ruta", `${HOST}//api/`, "/items", `${HOST}//api/items`],
  ["base con // en medio de su ruta", `${HOST}/api//v2`, "/items", `${HOST}/api//v2/items`],
  ["ruta con // en medio", `${HOST}/api`, "/a//b", `${HOST}/api/a//b`],
] as const;

describe("la dirección de una ruta dentro del servicio", () => {
  // `new URL` leaves the address unnormalized: the join does not depend on who prepared it.
  it.each(JOINS)("%s, con la dirección recién leída", (_name, baseUrl, path, expected) => {
    expect(serviceUrl(new URL(baseUrl), path).href).toBe(expected);
  });

  it.each(JOINS)("%s, desde los datos de la conexión", (_name, baseUrl, path, expected) => {
    expect(serviceUrl(baseOf(baseUrl), path).href).toBe(expected);
  });

  it("una // en la ruta de la dirección no cambia de servidor", () => {
    const base = baseOf(`${HOST}//otro.example.test/x`);
    const url = serviceUrl(base, "/items");
    expect(url.origin).toBe(HOST);
    expect(url.href).toBe(`${HOST}//otro.example.test/x/items`);
  });

  it("no cambia la dirección del servicio que recibe", () => {
    const base = new URL(`${HOST}/api/`);
    serviceUrl(base, "/items");
    expect(base.href).toBe(`${HOST}/api/`);
  });
});

/**
 * The Unicode whitespace written in UTF-8, byte by byte: NBSP, NEL, BOM and the ideographic space.
 */
const UTF8_BLANKS = [
  [0xc2, 0xa0],
  [0xc2, 0x85],
  [0xef, 0xbb, 0xbf],
  [0xe3, 0x80, 0x80],
].map((bytes) => String.fromCharCode(...bytes));

/**
 * The one-character whitespace: spaces, controls except the null, `+`, and Latin-1 NBSP and NEL.
 */
function isServiceBlank(char: string): boolean {
  const point = char.codePointAt(0) ?? 0;
  return (point >= 0x01 && point <= 0x20) || [0x7f, 0x85, 0xa0].includes(point) || char === "+";
}

/**
 * The path without the whitespace a service that trims removes (the null byte cuts, it is not
 * removed).
 */
function withoutServiceBlanks(text: string): string {
  const joined = UTF8_BLANKS.reduce((read, blank) => read.replaceAll(blank, ""), text);
  return [...joined].filter((char) => !isServiceBlank(char)).join("");
}

/**
 * What a service that decodes the path `rounds` times and then resolves the dots would serve. With
 * `trims`, it also removes whitespace before each decoding and after the last one. It is written
 * apart from the connector rule, on purpose: that way it is not compared with itself.
 */
function servedBy(pathname: string, rounds: number, trims: boolean): string {
  const trim = (text: string) => (trims ? withoutServiceBlanks(text) : text);
  let read = trim(pathname);
  for (let round = 0; round < rounds; round += 1) {
    read = trim(
      read.replace(/%([0-9a-f]{2})/gi, (_all, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      ),
    );
  }
  return posix.normalize(read.replaceAll("\\", "/"));
}

const MAX_ROUNDS = 6;

/** The address that would be asked, or `null` if the path is rejected as a configuration error. */
function requested(base: URL, path: string): URL | null {
  try {
    return serviceUrl(base, path);
  } catch (error) {
    expect(sourceErrorClass(error), path).toBe("configuration");
    return null;
  }
}

/** The readings of the asked address that fall outside the path of the service address. */
function escapes(url: URL): string[] {
  const readings = Array.from({ length: MAX_ROUNDS + 1 }, (_, rounds) => [
    servedBy(url.pathname, rounds, false),
    servedBy(url.pathname, rounds, true),
  ]).flat();
  return readings.filter((read) => !`${read}/`.startsWith("/api/v1/"));
}

const DOTS = [
  ".",
  "%2e",
  "%2E",
  "%252e",
  "%25252E",
  "%%32E",
  "%25%32%45",
  // `%2e` split by a whitespace, which a service that trims between decodings joins.
  "%2%20e",
  "%2+e",
  "%2%C2%A0e",
];
const SLASHES = ["/", "%2f", "%2F", "%5c", "%5C", "%252F", "%252f", "%255C", "%25252F", "%%32F"];

/** Each way of writing `..`, between each pair of ways of writing the slash. */
function encodedClimbs(): string[] {
  const paths: string[] = [];
  for (const first of DOTS) {
    for (const second of DOTS) {
      for (const before of SLASHES) {
        for (const after of SLASHES) {
          paths.push(`/x${before}${first}${second}${after}..${after}admin`);
          paths.push(`/${first}${second}${after}admin`);
        }
      }
    }
  }
  return paths;
}

/**
 * Paths that go up for a service that also removes something from the segment before resolving it.
 */
const TRIMMED_CLIMBS = [
  "/..;/admin",
  "/..;v=1/admin",
  "/%2e%2e%3b/admin",
  "/x%2F..%3Bv%2Fadmin",
  "/.%09./admin",
  "/.%0A./admin",
  "/..%20/admin",
  "/..%00/admin",
  "/..%00.json",
  "/..%3Fx",
  "/..%23x",
  // Whitespace removed between one decoding and another, `+` as space and Unicode whitespace.
  "/%2%20e%2%20e/admin",
  "/%2%09e%2%09e/admin",
  "/..+/admin",
  "/.%2B./admin",
  "/..%C2%A0/admin",
  "/..%EF%BB%BF/admin",
  // A service that removes the null byte instead of cutting there.
  "/%2%00e%2%00e/admin",
];

/** Paths with encoded parts that cannot go up: they are asked just as written. */
const CONTAINED = [
  "/archivos/a%2Fb",
  "/archivos/a%252Fb",
  "/archivos/a%5Cb",
  "/proyectos/equipo%2Fherramienta/pedidos",
  "/%2F%2Fotro.example.test/x",
  "/a%20b",
  "/a+b",
  "/notas/a%C2%A0b",
  "/.%20a",
  "/caf%C3%A9",
  "/caf%E9",
  "/a%2Eb",
  "/version%2E2",
  "/.well-known/datos",
  "/a%2F.oculto",
  "/...",
  "/a%2F...%2Fb",
  "/100%25",
  "/100%",
  "/%zz",
  "/cosas;color=rojo/..a",
];

describe("una ruta codificada no sube de carpeta", () => {
  const base = new URL(`${HOST}/api/v1`);

  // Both examples.
  it.each(["/..%2Fadmin", "/%5C..%5Cadmin"])("%s no se pide", (path) => {
    const url = requested(base, path);
    expect(url === null ? [] : escapes(url)).toEqual([]);
    expect(url).toBeNull();
  });

  it("de ninguna forma de escribirla, con cualquier número de decodificaciones", () => {
    const paths = encodedClimbs();
    const accepted = paths.filter((path) => {
      const url = requested(base, path);
      return url !== null && escapes(url).length > 0;
    });
    expect(paths.length).toBeGreaterThan(1000);
    expect(accepted).toEqual([]);
  });

  it.each(TRIMMED_CLIMBS)("%s se rechaza", (path) => {
    expect(requested(base, path)).toBeNull();
  });

  it.each(CONTAINED)("%s se pide como se escribió y no sale de la dirección", (path) => {
    const url = serviceUrl(base, path);
    expect(url.href).toBe(`${HOST}/api/v1${path}`);
    expect(escapes(url)).toEqual([]);
  });

  it.each(CLIMBING_NAMES)("el nombre hostil %s no se pide", (name) => {
    expect(requested(base, `/${name}`)).toBeNull();
  });

  it("el error dice por qué, sin repetir la ruta", () => {
    expect(() => serviceUrl(base, "/secreta%2F..%2Fadmin")).toThrow(
      /^The path cannot go up a folder, not even with encoded slashes or dots$/,
    );
  });
});

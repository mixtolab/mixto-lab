/**
 * La dirección exacta que sale de unir la dirección del servicio con una ruta (ADR 0155), y que
 * una ruta codificada no suba de carpeta (ADR 0156). Lo demás que esa unión rechaza se prueba en
 * `connector.test.ts`, "a dónde puede llegar una petición".
 */
import { posix } from "node:path";
import { assertFieldValues, sourceErrorClass } from "@mixto/connectors";
import { CLIMBING_NAMES } from "@mixto/source-kit/testing/climbing-names";
import { describe, expect, it } from "vitest";
import { API_MANIFEST } from "./manifest";
import { type ApiConfig, serviceUrl, settingsOf } from "./settings";

/** La dirección del servicio tal como queda al leer los datos de una conexión. */
function baseOf(baseUrl: string): URL {
  const config = assertFieldValues(API_MANIFEST.config.fields, {
    baseUrl,
    authType: "none",
  }) as ApiConfig;
  return settingsOf(config).base;
}

const HOST = "https://servicio.example.test";

/** [caso, dirección del servicio, ruta, dirección exacta que se pide]. */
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
  // Lo de adentro no se toca: es lo que escribió quien configuró.
  ["base con // al principio de su ruta", `${HOST}//api/`, "/items", `${HOST}//api/items`],
  ["base con // en medio de su ruta", `${HOST}/api//v2`, "/items", `${HOST}/api//v2/items`],
  ["ruta con // en medio", `${HOST}/api`, "/a//b", `${HOST}/api/a//b`],
] as const;

describe("la dirección de una ruta dentro del servicio", () => {
  // `new URL` deja la dirección sin normalizar: la unión no depende de quién la preparó.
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

/** Los blancos de Unicode escritos en UTF-8, byte a byte: NBSP, NEL, BOM y el espacio ideográfico. */
const UTF8_BLANKS = [
  [0xc2, 0xa0],
  [0xc2, 0x85],
  [0xef, 0xbb, 0xbf],
  [0xe3, 0x80, 0x80],
].map((bytes) => String.fromCharCode(...bytes));

/** Los blancos de un carácter: espacios, controles salvo el nulo, `+`, y NBSP y NEL de Latin-1. */
function isServiceBlank(char: string): boolean {
  const point = char.codePointAt(0) ?? 0;
  return (point >= 0x01 && point <= 0x20) || [0x7f, 0x85, 0xa0].includes(point) || char === "+";
}

/** La ruta sin los blancos que quita un servicio que recorta (el byte nulo corta, no se quita). */
function withoutServiceBlanks(text: string): string {
  const joined = UTF8_BLANKS.reduce((read, blank) => read.replaceAll(blank, ""), text);
  return [...joined].filter((char) => !isServiceBlank(char)).join("");
}

/**
 * Lo que serviría un servicio que decodifica la ruta `rounds` veces y después resuelve los puntos.
 * Con `trims`, además quita los blancos antes de cada decodificación y después de la última.
 * Está escrito aparte de la regla del conector, a propósito: así no se compara consigo misma.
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

/** La dirección que se pediría, o `null` si la ruta se rechaza como error de configuración. */
function requested(base: URL, path: string): URL | null {
  try {
    return serviceUrl(base, path);
  } catch (error) {
    expect(sourceErrorClass(error), path).toBe("configuration");
    return null;
  }
}

/** Las lecturas de la dirección pedida que quedan fuera de la ruta de la dirección del servicio. */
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
  // `%2e` partido por un blanco, que un servicio que recorta entre decodificaciones junta.
  "%2%20e",
  "%2+e",
  "%2%C2%A0e",
];
const SLASHES = ["/", "%2f", "%2F", "%5c", "%5C", "%252F", "%252f", "%255C", "%25252F", "%%32F"];

/** Cada forma de escribir `..`, entre cada par de formas de escribir la barra. */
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

/** Rutas que suben para un servicio que además quita algo del segmento antes de resolverlo. */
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
  // Blancos que se quitan entre una decodificación y otra, `+` como espacio y blancos de Unicode.
  "/%2%20e%2%20e/admin",
  "/%2%09e%2%09e/admin",
  "/..+/admin",
  "/.%2B./admin",
  "/..%C2%A0/admin",
  "/..%EF%BB%BF/admin",
  // Un servicio que quita el byte nulo en vez de cortar ahí.
  "/%2%00e%2%00e/admin",
];

/** Rutas con partes codificadas que no pueden subir: se piden tal como se escribieron. */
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

  // Los dos ejemplos.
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

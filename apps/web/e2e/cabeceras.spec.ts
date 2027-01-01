import { resetInstallation } from "./db";
import {
  FLOWS,
  FLOWS_HTTPS,
  FLOWS_SERVERLESS,
  FLOWS_SERVERLESS_HTTPS,
  FLOWS_TICK_SECRET,
  type FlowsInstance,
} from "./env";
import { type APIRequestContext, expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO, salir } from "./helpers";
import { exigirS3EnElRecorrido } from "./servicios";

/**
 * What the server tells the browser (S2: CN-01, SR-02, SR-05 and CN-02; ADR 0058), asked to the
 * real app: a page, an API route, a static file and a page that does not exist, in server mode and
 * in serverless mode, without https and with https. Each response carries each header with its
 * value; the https one (HSTS) only when the app goes over https.
 */

const UN_ANO = 31_536_000;

interface Caso {
  nombre: string;
  instancia: FlowsInstance;
  https: boolean;
  /** The serverless installation only exists with the test S3 service. */
  necesitaS3?: boolean;
}

const CASOS: Caso[] = [
  { nombre: "modo servidor, sin https", instancia: FLOWS, https: false },
  { nombre: "modo servidor, con https", instancia: FLOWS_HTTPS, https: true },
  {
    nombre: "modo serverless, sin https",
    instancia: FLOWS_SERVERLESS,
    https: false,
    necesitaS3: true,
  },
  {
    nombre: "modo serverless, con https",
    instancia: FLOWS_SERVERLESS_HTTPS,
    https: true,
    necesitaS3: true,
  },
];

function directivas(politica: string): Map<string, string[]> {
  const mapa = new Map<string, string[]>();
  for (const parte of politica.split(";")) {
    const [nombre, ...valores] = parte.trim().split(/\s+/);
    if (nombre) mapa.set(nombre, valores);
  }
  return mapa;
}

interface Esperado {
  https: boolean;
  /** A page the server builds: its policy brings a nonce. */
  conNonce: boolean;
  /** Route with a single-use token. */
  conToken?: boolean;
  /** A build file: keeps its own cache. */
  estatico?: boolean;
}

/** Checks each security header of a response. Returns the nonce, if it brings one. */
function revisarCabeceras(cabeceras: Record<string, string>, esperado: Esperado): string | null {
  const politica = cabeceras["content-security-policy"];
  expect(politica, "Content-Security-Policy").toBeTruthy();
  const d = directivas(politica ?? "");
  expect(d.get("default-src")).toEqual(["'self'"]);
  expect(d.get("object-src")).toEqual(["'none'"]);
  expect(d.get("base-uri")).toEqual(["'none'"]);
  expect(d.get("frame-ancestors")).toEqual(["'none'"]);
  expect(d.get("form-action")).toEqual(["'self'"]);
  const scripts = d.get("script-src") ?? [];
  const estilos = d.get("style-src") ?? [];
  for (const abierto of ["'unsafe-inline'", "'unsafe-eval'", "*", "data:", "http:", "https:"]) {
    expect(scripts, `script-src no abre ${abierto}`).not.toContain(abierto);
    expect(estilos, `style-src no abre ${abierto}`).not.toContain(abierto);
  }
  // The only extra thing open: `data:` images, for the connectors' drawings (ADR 0058).
  expect(d.get("img-src")).toEqual(["'self'", "data:"]);
  for (const [nombre, valores] of d) {
    if (nombre !== "img-src") expect(valores, `${nombre} no abre data:`).not.toContain("data:");
  }
  let nonce: string | null = null;
  if (esperado.conNonce) {
    const conNonce = scripts.find((valor) => valor.startsWith("'nonce-"));
    expect(conNonce, "script-src lleva un nonce").toBeTruthy();
    nonce = (conNonce ?? "").slice("'nonce-".length, -1);
    expect(nonce.length).toBeGreaterThanOrEqual(22);
    expect(scripts).toContain("'strict-dynamic'");
    expect(estilos).toContain(`'nonce-${nonce}'`);
  }
  expect(d.has("upgrade-insecure-requests")).toBe(esperado.https);

  expect(cabeceras["x-content-type-options"]).toBe("nosniff");
  expect(cabeceras["referrer-policy"]).toBe(esperado.conToken ? "strict-origin" : "same-origin");
  if (esperado.conToken) expect(cabeceras["x-robots-tag"]).toBe("noindex, nofollow");

  const hsts = cabeceras["strict-transport-security"];
  if (esperado.https) {
    expect(hsts).toBe(`max-age=${UN_ANO}; includeSubDomains`);
  } else {
    expect(hsts, "sin https no va HSTS").toBeUndefined();
  }

  const cache = cabeceras["cache-control"] ?? "";
  if (esperado.estatico) {
    expect(cache).toContain("immutable");
    expect(cache).not.toContain("no-store");
  } else {
    expect(cache.split(",").map((parte) => parte.trim())).toContain("no-store");
  }
  return nonce;
}

/** The nonces the page put in its scripts and styles. */
function noncesDelHtml(html: string): Set<string> {
  return new Set(
    [...html.matchAll(/<(?:script|style)\b[^>]*\snonce="([^"]+)"/g)].map((m) => m[1] ?? ""),
  );
}

async function revisarInstalacion(request: APIRequestContext, caso: Caso): Promise<void> {
  const base = caso.instancia.url;
  const https = caso.https;

  // A page. Which one it shows (sign-in or first start) depends on what the database has.
  const pagina = await request.get(`${base}/login`);
  expect(pagina.status()).toBe(200);
  const nonce = revisarCabeceras(pagina.headers(), { https, conNonce: true });
  const html = await pagina.text();
  // The frame put this response's nonce in its scripts, and the page brings no other.
  expect([...noncesDelHtml(html)]).toEqual([nonce]);

  // An API route.
  const api = await request.get(`${base}/api/health`);
  revisarCabeceras(api.headers(), { https, conNonce: true });

  // A static build file, taken from the page itself.
  const script = html.match(/<script\b[^>]*\ssrc="(\/_next\/static\/[^"]+\.js)"/)?.[1];
  expect(script, "la página trae un script de la construcción").toBeTruthy();
  const estatico = await request.get(`${base}${script}`);
  expect(estatico.status()).toBe(200);
  revisarCabeceras(estatico.headers(), { https, conNonce: false, estatico: true });

  // A page that does not exist.
  const noExiste = await request.get(`${base}/esta-ruta-no-existe-${Date.now()}`);
  expect(noExiste.status()).toBe(404);
  revisarCabeceras(noExiste.headers(), { https, conNonce: true });

  // What the earlier step itself responds (a submission from another site) carries them too.
  const rechazado = await request.post(`${base}/api/health`, {
    headers: { origin: "https://otro.ejemplo.test" },
  });
  expect(rechazado.status()).toBe(403);
  revisarCabeceras(rechazado.headers(), { https, conNonce: true });

  // Routes with a single-use token do not send their address to anyone and are not indexed (SR-02).
  for (const ruta of [
    "/invite/token-inventado-de-prueba",
    "/reset-password/token-inventado-de-prueba",
  ]) {
    const conToken = await request.get(`${base}${ruta}`);
    expect(conToken.status()).toBe(200);
    revisarCabeceras(conToken.headers(), { https, conNonce: true, conToken: true });
    const texto = await conToken.text();
    expect(texto).toMatch(/<meta name="referrer" content="strict-origin"\s*\/?>/);
    expect(texto).toMatch(/<meta name="robots" content="noindex, nofollow"\s*\/?>/);
  }
}

for (const caso of CASOS) {
  test(`cabeceras de seguridad en toda respuesta: ${caso.nombre}`, async ({ request }) => {
    if (caso.necesitaS3 === true) exigirS3EnElRecorrido(test);
    await revisarInstalacion(request, caso);
  });
}

test("con https, salir borra la cookie de sesión con __Host- y Secure, y pide limpiar el navegador", async ({
  request,
}) => {
  const salida = await request.post(`${FLOWS_HTTPS.url}/api/auth/sign-out`, {
    headers: { origin: FLOWS_HTTPS.appUrl },
    maxRedirects: 0,
  });
  expect(salida.status()).toBe(303);
  revisarCabeceras(salida.headers(), { https: true, conNonce: true });
  expect(salida.headers()["clear-site-data"]).toBe('"cache", "storage"');
  const cookies = salida
    .headersArray()
    .filter(({ name }) => name.toLowerCase() === "set-cookie")
    .map(({ value }) => value);
  const sesion = cookies.find((valor) => valor.startsWith("__Host-mixto.session_token="));
  expect(sesion, `cookie de sesión borrada en: ${cookies.join(" | ")}`).toBeTruthy();
  const atributos = (sesion ?? "").split(";").map((parte) => parte.trim().toLowerCase());
  expect(atributos).toContain("secure");
  expect(atributos).toContain("path=/");
  expect(atributos).toContain("httponly");
  expect(atributos.some((parte) => parte.startsWith("domain="))).toBe(false);
  expect(atributos.some((parte) => parte === "max-age=0" || parte.startsWith("expires="))).toBe(
    true,
  );
  // No cookie of the app goes out without `Secure` or without the prefix under https.
  for (const valor of cookies) {
    expect(valor).toMatch(/^__Host-/);
    expect(valor.split(";").map((parte) => parte.trim().toLowerCase())).toContain("secure");
  }
});

test("las preferencias se leen con el nombre de su instalación: __Host- solo con https", async ({
  request,
}) => {
  /**
   * The root of the page that is built with these cookies (language and color mode). One that does
   * not exist is asked for: it does not redirect according to what the database has, and on
   * following a redirect Playwright does not repeat the `cookie` header set by hand.
   */
  const raiz = async (instancia: FlowsInstance, cookie: string) => {
    const respuesta = await request.get(`${instancia.url}/pagina-que-no-existe`, {
      headers: { cookie, "accept-language": "es" },
      maxRedirects: 0,
    });
    expect(respuesta.status()).toBe(404);
    return (await respuesta.text()).match(/<html[^>]*>/)?.[0] ?? "";
  };
  const conPrefijo = "__Host-mixto-locale=en; __Host-mixto-mode=dark";
  const sinPrefijo = "mixto-locale=en; mixto-mode=dark";

  // With https only the cookie with `__Host-` counts: the other could have been planted by an
  // unencrypted connection.
  expect(await raiz(FLOWS_HTTPS, conPrefijo)).toBe('<html lang="en" data-mode="dark">');
  expect(await raiz(FLOWS_HTTPS, sinPrefijo)).toBe('<html lang="es" data-mode="system">');
  // Over http there is no prefix (the browser would not keep the cookie).
  expect(await raiz(FLOWS, sinPrefijo)).toBe('<html lang="en" data-mode="dark">');
  expect(await raiz(FLOWS, conPrefijo)).toBe('<html lang="es" data-mode="system">');
});

test.describe("lo que guarda el navegador", () => {
  test.beforeEach(async () => {
    await resetInstallation();
  });

  test("las páginas con sesión y sus datos van sin copia, y salir pide limpiar el navegador", async ({
    page,
  }) => {
    await completarPrimerArranque(page);
    const espacio = `/w/${ESPACIO.direccion}`;

    for (const ruta of [espacio, `${espacio}/settings/members`, `${espacio}/datasets`]) {
      const conSesion = await page.request.get(ruta);
      expect(conSesion.status(), ruta).toBe(200);
      revisarCabeceras(conSesion.headers(), { https: false, conNonce: true });
      // The same screen asked for as the app asks for it on navigating without reloading.
      const navegando = await page.request.get(ruta, { headers: { rsc: "1" } });
      expect(navegando.status(), `${ruta} (navegación)`).toBe(200);
      expect(navegando.headers()["cache-control"], `${ruta} (navegación)`).toBe("no-store");
    }

    // Signing out: the response asks the browser to clear its cache and what is stored, and deletes
    // the cookie.
    const respuesta = page.waitForResponse(
      (r) => r.url().endsWith("/api/auth/sign-out") && r.request().method() === "POST",
    );
    await salir(page);
    const salida = await respuesta;
    expect(salida.status()).toBe(303);
    expect(await salida.headerValue("clear-site-data")).toBe('"cache", "storage"');
    expect(await salida.headerValue("cache-control")).toBe("no-store");
    const cookies = await salida.headerValues("set-cookie");
    expect(cookies.some((valor) => /^mixto\.session_token=;/.test(valor))).toBe(true);

    // Once out, the page with a session does not open: neither from the network nor from a copy.
    const despues = await page.request.get(espacio, { maxRedirects: 0 });
    expect(despues.status()).toBe(307);
    await page.goBack();
    await expect(page).toHaveURL(/\/login/);
  });

  test("el punto de entrada de tareas no se guarda, con o sin el secreto", async ({ request }) => {
    const sinSecreto = await request.post(`${FLOWS.url}/api/internal/tick`);
    expect(sinSecreto.status()).toBe(401);
    expect(sinSecreto.headers()["cache-control"]).toBe("no-store");
    const conSecreto = await request.post(`${FLOWS.url}/api/internal/tick`, {
      headers: { authorization: `Bearer ${FLOWS_TICK_SECRET}` },
    });
    expect(conSecreto.status()).toBe(200);
    expect(conSecreto.headers()["cache-control"]).toBe("no-store");
  });
});

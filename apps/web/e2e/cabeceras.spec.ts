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
 * Lo que el servidor le dice al navegador (S2: CN-01, SR-02, SR-05 y CN-02; ADR 0058), pedido a la
 * app de verdad: una página, una ruta de API, un archivo estático y una página que no existe, en
 * modo servidor y en modo serverless, sin https y con https. Cada respuesta lleva cada cabecera
 * con su valor; la de https (HSTS) solo cuando la app va por https.
 */

const UN_ANO = 31_536_000;

interface Caso {
  nombre: string;
  instancia: FlowsInstance;
  https: boolean;
  /** La instalación serverless solo existe con el servicio S3 de las pruebas. */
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
  /** Una página que el servidor arma: su política trae un nonce. */
  conNonce: boolean;
  /** Ruta con un token de un solo uso. */
  conToken?: boolean;
  /** Un archivo de la construcción: guarda su propia caché. */
  estatico?: boolean;
}

/** Comprueba cada cabecera de seguridad de una respuesta. Devuelve el nonce, si trae uno. */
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
  // Lo único abierto de más: imágenes `data:`, para los dibujos de los conectores (ADR 0058).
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
  expect(cabeceras["referrer-policy"]).toBe(esperado.conToken ? "no-referrer" : "same-origin");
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

/** Los nonces que la página puso en sus scripts y estilos. */
function noncesDelHtml(html: string): Set<string> {
  return new Set(
    [...html.matchAll(/<(?:script|style)\b[^>]*\snonce="([^"]+)"/g)].map((m) => m[1] ?? ""),
  );
}

async function revisarInstalacion(request: APIRequestContext, caso: Caso): Promise<void> {
  const base = caso.instancia.url;
  const https = caso.https;

  // Una página. La que muestre (entrar o el primer arranque) depende de lo que tenga la base.
  const pagina = await request.get(`${base}/login`);
  expect(pagina.status()).toBe(200);
  const nonce = revisarCabeceras(pagina.headers(), { https, conNonce: true });
  const html = await pagina.text();
  // El marco puso el nonce de esta respuesta en sus scripts, y la página no trae otro.
  expect([...noncesDelHtml(html)]).toEqual([nonce]);

  // Una ruta de API.
  const api = await request.get(`${base}/api/health`);
  revisarCabeceras(api.headers(), { https, conNonce: true });

  // Un archivo estático de la construcción, sacado de la propia página.
  const script = html.match(/<script\b[^>]*\ssrc="(\/_next\/static\/[^"]+\.js)"/)?.[1];
  expect(script, "la página trae un script de la construcción").toBeTruthy();
  const estatico = await request.get(`${base}${script}`);
  expect(estatico.status()).toBe(200);
  revisarCabeceras(estatico.headers(), { https, conNonce: false, estatico: true });

  // Una página que no existe.
  const noExiste = await request.get(`${base}/esta-ruta-no-existe-${Date.now()}`);
  expect(noExiste.status()).toBe(404);
  revisarCabeceras(noExiste.headers(), { https, conNonce: true });

  // Lo que el propio paso previo responde (un envío desde otro sitio) también las lleva.
  const rechazado = await request.post(`${base}/api/health`, {
    headers: { origin: "https://otro.ejemplo.test" },
  });
  expect(rechazado.status()).toBe(403);
  revisarCabeceras(rechazado.headers(), { https, conNonce: true });

  // Las rutas con un token de un solo uso no mandan su dirección a nadie ni se indexan (SR-02).
  for (const ruta of [
    "/invite/token-inventado-de-prueba",
    "/reset-password/token-inventado-de-prueba",
  ]) {
    const conToken = await request.get(`${base}${ruta}`);
    expect(conToken.status()).toBe(200);
    revisarCabeceras(conToken.headers(), { https, conNonce: true, conToken: true });
    const texto = await conToken.text();
    expect(texto).toMatch(/<meta name="referrer" content="no-referrer"\s*\/?>/);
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
  // Ninguna cookie de la app sale sin `Secure` ni sin el prefijo bajo https.
  for (const valor of cookies) {
    expect(valor).toMatch(/^__Host-/);
    expect(valor.split(";").map((parte) => parte.trim().toLowerCase())).toContain("secure");
  }
});

test("las preferencias se leen con el nombre de su instalación: __Host- solo con https", async ({
  request,
}) => {
  /**
   * La raíz de la página que se arma con estas cookies (idioma y modo de color). Se pide una que no
   * existe: no redirige según lo que tenga la base, y al seguir una redirección Playwright no repite
   * la cabecera `cookie` puesta a mano.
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

  // Con https solo cuenta la cookie con `__Host-`: la otra pudo plantarla una conexión sin cifrar.
  expect(await raiz(FLOWS_HTTPS, conPrefijo)).toBe('<html lang="en" data-mode="dark">');
  expect(await raiz(FLOWS_HTTPS, sinPrefijo)).toBe('<html lang="es" data-mode="system">');
  // Por http no hay prefijo (el navegador no guardaría la cookie).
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
      // La misma pantalla pedida como la pide la app al navegar sin recargar.
      const navegando = await page.request.get(ruta, { headers: { rsc: "1" } });
      expect(navegando.status(), `${ruta} (navegación)`).toBe(200);
      expect(navegando.headers()["cache-control"], `${ruta} (navegación)`).toBe("no-store");
    }

    // Salir: la respuesta pide al navegador borrar su caché y lo guardado, y borra la cookie.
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

    // Ya fuera, la página con sesión no se abre: ni desde la red ni desde una copia.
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

/**
 * Changing theme produces no flicker or reload (task 24 of F2). It is not measured with waits: a
 * sampler put in before the page notes the colors in each frame, so a frame with the colors of
 * another theme is left written.
 */
import { withDatabase } from "./db";
import { expect, type Page, type Request, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { guardarTema, rgb } from "./temas";

const UNO = { fondo: "#fef3c7", principal: "#7c2d12" };
const DOS = { fondo: "#ecfeff", principal: "#134e4a" };
const OSCURO = { fondo: "#1e293b", principal: "#fda4af" };
const OTRO_ESPACIO = { nombre: "Segundo espacio", direccion: "segundo-espacio" };

const tema = (claro: typeof UNO) => ({
  light: { background: claro.fondo, primary: claro.principal },
  dark: { background: OSCURO.fondo, primary: OSCURO.principal },
});

/** The pair that identifies a theme on screen: the painted background and the primary color. */
const par = (t: typeof UNO) => `${rgb(t.fondo)} ${t.principal}`;

/** Notes in each frame the pair being painted, from before there is a document. */
async function muestrearCuadros(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const frames: string[] = [];
    Reflect.set(window, "__cuadros", frames);
    const sample = () => {
      if (document.body) {
        const background = getComputedStyle(document.body).backgroundColor;
        const primary = getComputedStyle(document.documentElement)
          .getPropertyValue("--mx-primary")
          .trim();
        frames.push(`${background} ${primary}`);
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

/** Waits a few more frames and returns the distinct pairs seen, in order of appearance. */
async function cuadrosVistos(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    for (let i = 0; i < 5; i += 1) await new Promise((done) => requestAnimationFrame(done));
    const frames = Reflect.get(window, "__cuadros") as string[];
    if (frames.length < 3) throw new Error(`only ${frames.length} frames sampled`);
    return frames.filter((frame, i) => frame !== frames[i - 1]);
  });
}

/** Loads a screen from scratch and notes what the browser asked for. */
async function cargar(page: Page, ruta: string) {
  const pedidos: { tipo: string; ruta: string }[] = [];
  const anotar = (request: Request) => {
    const cabeceras = request.headers();
    // Next preloads the linked screens when it sees fit: it is not part of painting this one. They
    // are recognized by their header; any other request, a `fetch` too, is compared.
    if (cabeceras["next-router-prefetch"] || cabeceras["next-router-segment-prefetch"]) return;
    const url = new URL(request.url());
    pedidos.push({ tipo: request.resourceType(), ruta: url.pathname });
  };
  page.on("request", anotar);
  await page.goto(ruta, { waitUntil: "networkidle" });
  const cuadros = await cuadrosVistos(page);
  page.off("request", anotar);
  return { pedidos, cuadros };
}

/** The style sheets and the requests that are not build files. */
const propios = (pedidos: { tipo: string; ruta: string }[]) =>
  pedidos
    .filter((p) => p.tipo === "stylesheet" || !p.ruta.startsWith("/_next/static/"))
    .map((p) => `${p.tipo} ${p.ruta}`)
    .sort();

/** The HTML as it leaves the server brings the theme block before what is drawn. */
async function primeraRespuesta(page: Page, ruta: string, color: string, contenido: string) {
  const response = await page.request.get(ruta);
  expect(response.status()).toBe(200);
  const html = await response.text();
  const bloque = html.indexOf("<style data-mixto-theme");
  expect(bloque, `${ruta}: la respuesta trae el bloque del tema`).toBeGreaterThan(-1);
  const hoja = html.slice(bloque, html.indexOf("</style>", bloque));
  expect(hoja).toContain(`--mx-background:${color};`);
  expect(hoja).toContain('[data-mx-scope="dark"],:root[data-mode="dark"]{');
  const dibujo = html.indexOf(contenido);
  expect(dibujo, `${ruta}: la respuesta trae ${contenido}`).toBeGreaterThan(-1);
  expect(bloque, `${ruta}: el bloque va antes del contenido`).toBeLessThan(dibujo);
}

export function recorridosSinParpadeo(donde: string, despues: (page: Page) => Promise<void>): void {
  const inicio = `/w/${ESPACIO.direccion}`;

  test(`tema${donde}: la primera respuesta trae las variables; sin pedidos de más ni cuadros con otro tema`, async ({
    page,
    browser,
  }) => {
    await completarPrimerArranque(page);
    await muestrearCuadros(page);
    const deFabrica = await cargar(page, inicio);

    await guardarTema(ESPACIO.direccion, tema(UNO));
    await primeraRespuesta(page, inicio, UNO.fondo, "<main");
    const uno = await cargar(page, inicio);
    expect(uno.cuadros).toEqual([par(UNO)]);
    // With another theme exactly the same is asked: the colors do not arrive in a separate request.
    expect(propios(uno.pedidos)).toEqual(propios(deFabrica.pedidos));
    expect(uno.pedidos.filter((p) => p.tipo === "document")).toHaveLength(1);
    expect(
      uno.pedidos.filter((p) => p.tipo === "stylesheet" && !p.ruta.startsWith("/_next/static/")),
    ).toEqual([]);
    await despues(page);

    // Publishing another version is seen on the next load, and the previous one never appears.
    await guardarTema(ESPACIO.direccion, tema(DOS));
    expect((await cargar(page, inicio)).cuadros).toEqual([par(DOS)]);

    // Without JavaScript, so what is seen is only what the response brought.
    const quieto = await browser.newContext({
      javaScriptEnabled: false,
      storageState: await page.context().storageState(),
    });
    const sinScript = await quieto.newPage();
    await sinScript.goto(new URL(inicio, page.url()).toString());
    expect(await sinScript.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
      rgb(DOS.fondo),
    );
    await quieto.close();

    // Outside a workspace it also travels with the response.
    await page.context().clearCookies();
    await primeraRespuesta(page, "/login", DOS.fondo, "<main");
    expect((await cargar(page, "/login")).cuadros).toEqual([par(DOS)]);
  });

  test(`tema${donde}: pasar a oscuro y a claro no recarga ni muestra colores de otro tema`, async ({
    page,
  }) => {
    await completarPrimerArranque(page);
    await guardarTema(ESPACIO.direccion, tema(UNO));
    await muestrearCuadros(page);
    await cargar(page, inicio);
    await page.evaluate(() => Reflect.set(window, "__sinRecarga", true));
    const documentos: string[] = [];
    page.on("request", (r) => {
      if (r.resourceType() === "document" || r.resourceType() === "stylesheet") {
        documentos.push(r.url());
      }
    });

    for (const [opcion, modo] of [
      ["Oscuro", "dark"],
      ["Claro", "light"],
    ] as const) {
      await page.getByRole("button", { name: "Menú de la cuenta" }).locator("visible=true").click();
      const guardado = page.waitForResponse((r) => r.request().method() === "POST");
      await page.getByRole("menuitemradio", { name: opcion }).click();
      await expect(page.locator("html")).toHaveAttribute("data-mode", modo);
      await guardado;
      await page.waitForLoadState("networkidle");
    }
    expect(await cuadrosVistos(page)).toEqual([par(UNO), par(OSCURO), par(UNO)]);
    expect(await page.evaluate(() => Reflect.get(window, "__sinRecarga"))).toBe(true);
    expect(documentos).toEqual([]);
  });

  test(`tema${donde}: cambiar a un espacio con otro tema no recarga ni deja un cuadro sin tema`, async ({
    page,
  }) => {
    await completarPrimerArranque(page);
    await withDatabase(async (db) => {
      await db.$client.query(
        `with nuevo as (
           insert into workspace (id, slug, name, timezone, locale, currency, week_start)
           select gen_random_uuid(), $1, $2, timezone, locale, currency, week_start
           from workspace limit 1
           returning id
         ), persona as (
           insert into member (id, workspace_id, user_id, role)
           select gen_random_uuid(), nuevo.id, member.user_id, member.role from nuevo, member
           returning workspace_id
         )
         insert into theme (id, workspace_id, name, tokens, is_default)
         select gen_random_uuid(), id, 'Otro', '{"schemaVersion":2}'::jsonb, true from nuevo`,
        [OTRO_ESPACIO.direccion, OTRO_ESPACIO.nombre],
      );
    });
    await guardarTema(ESPACIO.direccion, tema(UNO));
    await guardarTema(OTRO_ESPACIO.direccion, tema(DOS));
    await muestrearCuadros(page);
    await cargar(page, inicio);
    await page.evaluate(() => Reflect.set(window, "__sinRecarga", true));

    await page.getByRole("button", { name: "Cambiar de espacio" }).locator("visible=true").click();
    await page.getByRole("menuitem", { name: OTRO_ESPACIO.nombre }).click();
    await page.waitForURL(`**/w/${OTRO_ESPACIO.direccion}`);
    await page.waitForLoadState("networkidle");

    await expect
      .poll(async () => (await cuadrosVistos(page)).at(-1), { message: "queda el tema nuevo" })
      .toBe(par(DOS));
    // A single change, from one theme to the other: neither the factory one nor a half-done one
    // along the way.
    expect(await cuadrosVistos(page)).toEqual([par(UNO), par(DOS)]);
    expect(await page.evaluate(() => Reflect.get(window, "__sinRecarga"))).toBe(true);
  });
}

import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, entrar, PROPIETARIO, salir } from "./helpers";

test.beforeEach(async () => {
  await resetInstallation();
});

type Modo = "light" | "dark";

/** Deja guardado el modo de color de la persona, como lo hace el menú de la cuenta. */
async function ponerModo(page: Page, modo: Modo): Promise<void> {
  await page.context().addCookies([{ name: "mixto-mode", value: modo, url: "http://localhost" }]);
}

/**
 * El logo está a la vista, uno solo, con su nombre accesible (el de la clave `app.name`), y va en
 * el color del texto del tema en ese modo (ADR 0143): ni el principal ni otro, oscuro en claro y
 * claro en oscuro. `forma` dice cuál se ve: el nombre con el símbolo o el símbolo solo.
 */
async function logoDelTema(page: Page, modo: Modo, forma: "completo" | "símbolo"): Promise<void> {
  await expect(page.locator("html")).toHaveAttribute("data-mode", modo);
  const logo = page.getByRole("img", { name: "Mixto Lab" });
  await expect(logo).toHaveCount(1);
  await expect(logo).toBeVisible();
  const medidas = await logo.evaluate((svg) => {
    // El color que da cada variable del tema, tal como el navegador lo escribe.
    const delTema = (variable: string) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${variable})`;
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    // La claridad de un color ya pintado, de 0 (negro) a 255 (blanco), sea cual sea su formato.
    const claridad = (color: string) => {
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!context) return Number.NaN;
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    // En el tema de fábrica el principal es la tinta del texto (ADR 0149): para saber cuál de
    // los dos toma el logo, mientras se mide el principal es otro. Cambiar el estilo desde un
    // script no pasa por la política de contenido.
    const raiz = document.documentElement;
    raiz.style.setProperty("--mx-primary", "rgb(1, 2, 3)");
    const color = getComputedStyle(svg).color;
    const medidas = {
      color,
      rellenos: [...svg.querySelectorAll("path")].map((trazo) => getComputedStyle(trazo).fill),
      texto: delTema("--mx-foreground"),
      principal: delTema("--mx-primary"),
      claridad: claridad(color),
      ancho: svg.getBoundingClientRect().width,
      alto: svg.getBoundingClientRect().height,
    };
    raiz.style.removeProperty("--mx-primary");
    return medidas;
  });
  // Si el texto y el principal fueran iguales, lo de abajo no distinguiría cuál toma el logo.
  expect(medidas.texto).not.toBe(medidas.principal);
  expect(medidas.color).toBe(medidas.texto);
  expect(medidas.rellenos).toEqual(
    Array.from({ length: forma === "completo" ? 2 : 1 }, () => medidas.texto),
  );
  if (modo === "light") expect(medidas.claridad).toBeLessThan(64);
  else expect(medidas.claridad).toBeGreaterThan(192);
  expect(medidas.alto).toBeGreaterThan(16);
  if (forma === "completo") expect(medidas.ancho).toBeGreaterThan(medidas.alto);
  else expect(medidas.ancho).toBeCloseTo(medidas.alto, 0);
}

/** Las tres pantallas públicas y el armazón de un espacio, en un modo y con un ancho. */
async function recorrerElLogo(page: Page, modo: Modo, armazon: "completo" | "símbolo") {
  await page.goto("/setup");
  await ponerModo(page, modo);
  await page.goto("/setup");
  await logoDelTema(page, modo, "completo");

  await completarPrimerArranque(page);
  await logoDelTema(page, modo, armazon);

  await salir(page);
  await logoDelTema(page, modo, "completo");

  await entrar(page, PROPIETARIO);
  await page.waitForURL("**/w/**");
  await logoDelTema(page, modo, armazon);
}

for (const modo of ["light", "dark"] as const) {
  test(`logo: se ve en el primer arranque, la entrada y el armazón, en modo ${modo}`, async ({
    page,
  }) => {
    await recorrerElLogo(page, modo, "completo");

    // Con la barra lateral plegada queda el símbolo solo, que es otra llamada.
    await page.getByRole("button", { name: "Plegar" }).click();
    await logoDelTema(page, modo, "símbolo");
  });
}

test.describe("en teléfono (390 px)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const modo of ["light", "dark"] as const) {
    test(`logo: en teléfono va en el color del texto, en modo ${modo}`, async ({ page }) => {
      await recorrerElLogo(page, modo, "símbolo");
    });
  }
});

/**
 * Dibuja una imagen que la app sirve, como la dibuja el navegador, y cuenta sus píxeles: los que
 * se ven, los que tienen color y la claridad de uno del cuerpo del símbolo (arriba a la
 * izquierda, a un décimo del ancho y a media altura).
 */
async function dibujar(page: Page, href: string) {
  return page.evaluate(async (src) => {
    const imagen = new Image();
    imagen.src = src;
    await imagen.decode();
    const lado = 180;
    const canvas = document.createElement("canvas");
    canvas.width = lado;
    canvas.height = lado;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no hay lienzo");
    context.drawImage(imagen, 0, 0, lado, lado);
    const { data } = context.getImageData(0, 0, lado, lado);
    let visibles = 0;
    let conColor = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [r = 0, g = 0, b = 0, a = 0] = data.subarray(i, i + 4);
      if (a > 0) visibles += 1;
      // Pesado por la opacidad, como en `scripts/marca.test.mjs`.
      if (((Math.max(r, g, b) - Math.min(r, g, b)) * a) / 255 > 6) conColor += 1;
    }
    const cuerpo = context.getImageData(lado / 10, lado / 2, 1, 1).data;
    return { visibles, conColor, cuerpo: [...cuerpo] };
  }, href);
}

test("logo: la página declara los íconos de la pestaña y la app, y se sirven", async ({ page }) => {
  await page.goto("/setup");
  const esperados = [
    { rel: "icon", sizes: "16x16", tipo: "image/png" },
    { rel: "icon", sizes: "32x32", tipo: "image/png" },
    { rel: "icon", sizes: "48x48", tipo: "image/png" },
    { rel: "icon", sizes: "any", tipo: "image/svg+xml" },
    { rel: "apple-touch-icon", sizes: "180x180", tipo: "image/png" },
  ];
  // Ni uno más: un ícono que se sume sin pasar por aquí no se habría mirado.
  await expect(page.locator('link[rel*="icon"]')).toHaveCount(esperados.length);
  for (const { rel, sizes, tipo } of esperados) {
    const enlace = page.locator(`link[rel="${rel}"][sizes="${sizes}"]`);
    await expect(enlace).toHaveCount(1);
    const href = await enlace.getAttribute("href");
    expect(href).toBeTruthy();
    const respuesta = await page.request.get(href ?? "");
    expect(respuesta.status()).toBe(200);
    expect(respuesta.headers()["content-type"]).toContain(tipo);
    const dibujo = await dibujar(page, href ?? "");
    expect(dibujo.visibles, `${rel} ${sizes} no pinta nada`).toBeGreaterThan(0);
    expect(dibujo.conColor, `${rel} ${sizes} tiene color`).toBe(0);
  }
});

test("logo: el ícono SVG de la pestaña va en negro en claro y en blanco en oscuro", async ({
  page,
}) => {
  // Se dibuja con las cabeceras de la app: si la política de contenido bloqueara su hoja de
  // estilos, quedaría negro también en oscuro.
  for (const [colorScheme, esperado] of [
    ["light", [17, 18, 20, 255]],
    ["dark", [255, 255, 255, 255]],
  ] as const) {
    await page.emulateMedia({ colorScheme });
    await page.goto("/setup");
    const href = await page.locator('link[rel="icon"][sizes="any"]').getAttribute("href");
    expect(href).toBeTruthy();
    expect((await dibujar(page, href ?? "")).cuerpo).toEqual(esperado);
  }
});

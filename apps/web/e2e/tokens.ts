/**
 * The token catalog in the app, with a theme of absurd colors: each token has a color of its own,
 * so any color that is painted and is not from the theme is seen (task 24 of F2).
 */
import {
  colorPrimitives,
  factoryTheme,
  mixedColors,
  radiusScale,
  THEME_COLOR_TOKENS,
  THEME_MODES,
  type ThemeColors,
  type ThemeMode,
  textScale,
} from "@mixto/core";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { guardarTema, rgb } from "./temas";

/** A distinct color per token and per mode. */
export function pintar(mode: ThemeMode): ThemeColors {
  const offset = mode === "light" ? 0 : THEME_COLOR_TOKENS.length;
  const hex = (n: number) => (n % 256).toString(16).padStart(2, "0");
  return Object.fromEntries(
    THEME_COLOR_TOKENS.map((token, i) => {
      const n = offset + i + 1;
      return [token, `#${hex(n * 47 + 13)}${hex(n * 91 + 101)}${hex(n * 29 + 211)}`];
    }),
  ) as ThemeColors;
}

export const ABSURDO = { light: pintar("light"), dark: pintar("dark") };

/** How the browser reports a `color-mix`, with just the decimals to compare it. */
const enSrgb = (canales: readonly number[]) =>
  `color(srgb ${canales.map((c) => c.toFixed(4)).join(" ")})`;

/** The colors the theme mixes from two of its own (ADR 0292): they belong to the theme too. */
function mezclados(colores: ThemeColors): string[] {
  const canal = (hex: string, i: number) => Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return Object.values(mixedColors).map(({ from, toward, percent }) =>
    enSrgb(
      [0, 1, 2].map(
        (i) =>
          (canal(colores[from], i) * (100 - percent) + canal(colores[toward], i) * percent) /
          100 /
          255,
      ),
    ),
  );
}

export const delModo = (mode: ThemeMode) => [
  ...Object.values(ABSURDO[mode]).map(rgb),
  ...mezclados(ABSURDO[mode]),
];

/** The colors painted inside whatever matches `selector`, each with who uses it. */
export async function coloresPintados(
  page: Page,
  selector: string,
): Promise<Record<string, string>> {
  return page.evaluate((query) => {
    const found: Record<string, string> = {};
    for (const root of document.querySelectorAll(query)) {
      for (const element of [root, ...root.querySelectorAll("*")]) {
        if (element.closest("[data-primitive-swatch]") || element.closest("[hidden]")) continue;
        const style = getComputedStyle(element);
        if (style.display === "none") continue;
        const painted: string[] = [style.color, style.backgroundColor];
        for (const side of ["Top", "Right", "Bottom", "Left"] as const) {
          if (Number.parseFloat(style[`border${side}Width`]) > 0) {
            painted.push(style[`border${side}Color`]);
          }
        }
        if (style.outlineStyle !== "none") painted.push(style.outlineColor);
        // Only shapes paint fill; elsewhere it is an inherited value that is not seen.
        if (element instanceof SVGGeometryElement) painted.push(style.fill, style.stroke);
        painted.push(...(style.boxShadow.match(/rgba?\([^)]*\)/g) ?? []));
        for (const color of painted) {
          if (color === "none" || color === "rgba(0, 0, 0, 0)") continue;
          found[color] ??=
            `<${element.tagName.toLowerCase()} class="${element.getAttribute("class") ?? ""}">`;
        }
      }
    }
    return found;
  }, selector);
}

export function ajenos(found: Record<string, string>, allowed: readonly string[]): string[] {
  const set = new Set(allowed);
  const comparable = (color: string) =>
    color.startsWith("color(srgb ")
      ? enSrgb(color.slice("color(srgb ".length, -1).split(" ").map(Number))
      : color;
  return Object.entries(found)
    .filter(([color]) => !set.has(comparable(color)))
    .map(([color, element]) => `${color} en ${element}`);
}

export function recorridoDelCatalogo(donde: string, medir: (page: Page) => Promise<void>): void {
  test(`catálogo de tokens${donde}: con un tema absurdo, todo lo pintado sale del tema, en claro y en oscuro`, async ({
    page,
  }) => {
    await completarPrimerArranque(page);
    await guardarTema(ESPACIO.direccion, ABSURDO);
    await page.goto(`/w/${ESPACIO.direccion}/settings/appearance`);
    await page.getByText("Para quien desarrolla con Mixto Lab").click();
    await page.getByRole("link", { name: "Todos los valores" }).click();
    await page.waitForURL(`**/w/${ESPACIO.direccion}/settings/appearance/catalog`);
    await expect(page.getByRole("heading", { name: "Catálogo de tokens" })).toBeVisible();
    await medir(page);

    for (const modoPersona of THEME_MODES) {
      await page
        .context()
        .addCookies([{ name: "mixto-mode", value: modoPersona, url: page.url() }]);
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-mode", modoPersona);

      const ids: string[][] = [];
      for (const mode of THEME_MODES) {
        const panel = `section[data-mx-scope="${mode}"]`;
        await expect(page.locator(panel)).toBeVisible();
        ids.push(
          await page
            .locator(`${panel} [data-token]`)
            .evaluateAll((rows) => rows.map((r) => r.getAttribute("data-token") ?? "")),
        );
        // Each panel paints only with the colors of its mode, whatever the person's is.
        const pintado = await coloresPintados(page, panel);
        expect(ajenos(pintado, delModo(mode)), `panel ${mode}`).toEqual([]);
        expect(Object.keys(pintado).length).toBeGreaterThan(20);
        // The samples use the real classes: their color arrives through the variables.
        const muestra = (nombre: string) => page.locator(`${panel} [data-sample-item="${nombre}"]`);
        await expect(muestra("card")).toHaveCSS("background-color", rgb(ABSURDO[mode].surface));
        await expect(muestra("menu")).toHaveCSS("color", rgb(ABSURDO[mode].surfaceForeground));
        await expect(muestra("tableHeader")).toHaveCSS(
          "background-color",
          rgb(ABSURDO[mode].surface),
        );
        await expect(muestra("raised")).toHaveCSS(
          "box-shadow",
          new RegExp(rgb(ABSURDO[mode].shadow).replace(/[()]/g, "\\$&")),
        );
        await expect(muestra("heading")).toHaveCSS("font-size", `${textScale.title.size}px`);
        // The absurd theme only changes colors: the radius is the factory one.
        await expect(muestra("radiusLarge")).toHaveCSS(
          "border-top-left-radius",
          `${factoryTheme.radius * radiusScale.large}px`,
        );
        await expect(muestra("figures")).toHaveCSS("font-variant-numeric", "tabular-nums");
      }
      expect(ids[0]?.length).toBeGreaterThan(150);
      expect(ids[1]).toEqual(ids[0]);

      // The rest of the screen (the frame and the tabs) uses the person's mode.
      const fuera = await coloresPintados(page, "body");
      expect(ajenos(fuera, [...delModo("light"), ...delModo("dark")]), "la pantalla").toEqual([]);
    }

    // The samples of the raw scale are data of the code: they are checked apart.
    const crudas = await page
      .locator("[data-primitive-swatch] rect")
      .evaluateAll((rects) => rects.map((r) => r.getAttribute("fill") ?? ""));
    const esperadas = Object.values(colorPrimitives).flatMap((steps) => Object.values(steps));
    expect(crudas).toEqual([...esperadas, ...esperadas]);
  });
}

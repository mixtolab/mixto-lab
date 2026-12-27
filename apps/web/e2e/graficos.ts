/**
 * Un gráfico en pantalla se redibuja al cambiar de modo o de tema, sin recargar, y su aviso sale
 * con el tema bajo la política de contenido de la app (tarea 2 de F2). El gráfico va en lienzo:
 * lo que se mira son sus píxeles. La pantalla es la de gráficos de muestra.
 */
import type { ThemeColorToken, ThemeMode, ThemeOverrides } from "@mixto/core";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { guardarTema } from "./temas";

type Locator = ReturnType<Page["locator"]>;

/** Colores que no se parecen entre sí ni a ninguno de fábrica, uno por token mirado. */
const PINTADOS = [
  "background",
  "chart1",
  "chart2",
  "chartTooltip",
  "chartSequential1",
  "chartSequential5",
] as const satisfies readonly ThemeColorToken[];
type Pintado = (typeof PINTADOS)[number];

const COLORES: Record<"uno" | "dos", Record<ThemeMode, Record<Pintado, string>>> = {
  uno: {
    light: {
      background: "#fef3c7",
      chart1: "#a21caf",
      chart2: "#0f766e",
      chartTooltip: "#c7f9cc",
      chartSequential1: "#fbcfe8",
      chartSequential5: "#831843",
    },
    dark: {
      background: "#1e293b",
      chart1: "#fde047",
      chart2: "#38bdf8",
      chartTooltip: "#3b0764",
      chartSequential1: "#422006",
      chartSequential5: "#fed7aa",
    },
  },
  dos: {
    light: {
      background: "#ecfeff",
      chart1: "#b45309",
      chart2: "#4338ca",
      chartTooltip: "#ffe4e6",
      chartSequential1: "#d9f99d",
      chartSequential5: "#365314",
    },
    dark: {
      background: "#2a0a18",
      chart1: "#5eead4",
      chart2: "#fb7185",
      chartTooltip: "#064e3b",
      chartSequential1: "#172554",
      chartSequential5: "#bfdbfe",
    },
  },
};

const tema = (nombre: keyof typeof COLORES): ThemeOverrides => COLORES[nombre];

/**
 * De los colores de los dos temas y los dos modos, cuáles tienen píxeles en el gráfico, como
 * `uno.light.chart1`. Solo cuenta un píxel opaco del color exacto.
 */
async function pintado(chart: Locator): Promise<string[]> {
  const buscados = Object.entries(COLORES).flatMap(([nombre, modos]) =>
    Object.entries(modos).flatMap(([modo, colores]) =>
      Object.entries(colores).map(([token, color]) => ({
        quien: `${nombre}.${modo}.${token}`,
        valor: Number.parseInt(color.slice(1), 16),
      })),
    ),
  );
  return chart.locator("[data-chart]").evaluate((box, wanted) => {
    const counts = new Map<number, number>();
    for (const canvas of box.querySelectorAll("canvas")) {
      const context = canvas.getContext("2d");
      if (!context || canvas.width === 0 || canvas.height === 0) continue;
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] !== 255) continue;
        const value = ((data[i] ?? 0) << 16) | ((data[i + 1] ?? 0) << 8) | (data[i + 2] ?? 0);
        counts.set(value, (counts.get(value) ?? 0) + 1);
      }
    }
    // Más que unos pocos: el borde suavizado de una forma puede dar cualquier color suelto.
    return wanted.filter((w) => (counts.get(w.valor) ?? 0) > 20).map((w) => w.quien);
  }, buscados);
}

/** Los colores que tienen que verse en un gráfico en reposo, y ninguno más de la lista. */
const enReposo = (nombre: keyof typeof COLORES, modo: ThemeMode, tokens: readonly Pintado[]) =>
  tokens.map((token) => `${nombre}.${modo}.${token}`);

const DE_BARRAS = ["background", "chart1", "chart2"] as const;
const DE_CALOR = ["background", "chartSequential1", "chartSequential5"] as const;

export function recorridoDeLosGraficos(donde: string, medir: (page: Page) => Promise<void>): void {
  test(`gráficos${donde}: cambiar de modo o de tema los redibuja sin recargar, y el aviso sale con el tema`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await completarPrimerArranque(page);
    await guardarTema(ESPACIO.direccion, tema("uno"));
    await page.goto(`/w/${ESPACIO.direccion}/settings/appearance`);
    await page.getByRole("link", { name: "Ver gráficos de muestra" }).click();
    await page.waitForURL(`**/w/${ESPACIO.direccion}/settings/appearance/charts`);
    await expect(page.getByRole("heading", { name: "Gráficos de muestra" })).toBeVisible();
    // Una recarga borra esta marca.
    await page.evaluate(() => Reflect.set(window, "__sinRecarga", true));

    const barras = page.getByRole("figure", { name: "Dos series por período" });
    const calor = page.getByRole("figure", { name: "Intensidad por período" });
    const seVe = async (nombre: keyof typeof COLORES, modo: ThemeMode) => {
      await expect.poll(() => pintado(barras)).toEqual(enReposo(nombre, modo, DE_BARRAS));
      await expect.poll(() => pintado(calor)).toEqual(enReposo(nombre, modo, DE_CALOR));
    };
    const elegirModo = async (opcion: string) => {
      await page.getByRole("button", { name: "Menú de la cuenta" }).click();
      await page.getByRole("menuitemradio", { name: opcion }).click();
    };
    /** Con el cursor encima aparece el aviso: su fondo es el del tema, y se va al salir. */
    const avisoCon = async (nombre: keyof typeof COLORES, modo: ThemeMode) => {
      await barras.locator("[data-chart]").hover();
      await expect.poll(() => pintado(barras)).toContain(`${nombre}.${modo}.chartTooltip`);
      await page.mouse.move(0, 0);
      await expect.poll(() => pintado(barras)).not.toContain(`${nombre}.${modo}.chartTooltip`);
    };

    await medir(page);
    await seVe("uno", "light");
    await avisoCon("uno", "light");

    // El modo, desde el menú de la cuenta.
    await elegirModo("Oscuro");
    await seVe("uno", "dark");
    await avisoCon("uno", "dark");

    // Según el sistema: cambia solo, sin tocar la página.
    await elegirModo("Según el sistema");
    await seVe("uno", "light");
    await page.emulateMedia({ colorScheme: "dark" });
    await seVe("uno", "dark");
    await page.emulateMedia({ colorScheme: "light" });
    await seVe("uno", "light");

    // El tema: se escribe en la base y la pantalla se vuelve a pedir sin recargar. Elegir "Claro"
    // con el sistema en claro no cambia el modo: lo que cambie es del tema.
    await guardarTema(ESPACIO.direccion, tema("dos"));
    await elegirModo("Claro");
    await seVe("dos", "light");
    await avisoCon("dos", "light");

    // El gráfico sigue el ancho de su caja, aunque la ventana no cambie. El ancho se pone por la
    // propiedad del estilo, que la política de contenido deja.
    await barras.locator("[data-chart]").evaluate((box) => {
      if (box instanceof HTMLElement) box.style.width = "240px";
    });
    await expect
      .poll(() =>
        barras
          .locator("[data-chart] canvas")
          .first()
          .evaluate((canvas) => canvas.getBoundingClientRect().width),
      )
      .toBe(240);
    await seVe("dos", "light");

    expect(await page.evaluate(() => Reflect.get(window, "__sinRecarga"))).toBe(true);
    await medir(page);
  });
}

/**
 * With fake faces and a fake clock: when it is drawn and with which list of fonts. In the browser,
 * with a real font file, `apps/web/e2e/graficos.spec.ts` tests it.
 */
import { type ChartTheme, chartTheme, factoryTheme } from "@mixto/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChartHandle, ChartSettings } from "./chart";
import {
  chartAfterFonts,
  drawableFamily,
  FONT_WAIT_MS,
  type FontFaceLike,
  LAST_RESORT_FAMILY,
  pendingFonts,
} from "./fonts";
import { ChartOptionError } from "./option";
import { FIXTURES } from "./testing/fixtures";
import { MARKED } from "./testing/marked-values";

/** A face that arrives or fails when the test says so. */
function face(family: string, status = "unloaded") {
  let done: () => void = () => {};
  let fail: () => void = () => {};
  const loading = new Promise<void>((resolve, reject) => {
    done = resolve;
    fail = () => reject(new Error("no llegó"));
  });
  loading.catch(() => {});
  const made = {
    family,
    status,
    load: vi.fn(() => loading),
    async arrives() {
      made.status = "loaded";
      done();
      await vi.advanceTimersByTimeAsync(0);
    },
    async breaks() {
      made.status = "error";
      fail();
      await vi.advanceTimersByTimeAsync(0);
    },
  };
  return made;
}

const base = chartTheme(factoryTheme, "light");
const themed = (family: string, text = base.text): ChartTheme => ({
  ...base,
  text,
  font: { ...base.font, family },
});
const LIST = "Prueba, monospace";

/** A chart that notes what it is asked to draw. */
function recorded(faces: FontFaceLike[], theme = themed(LIST)) {
  const log: string[] = [];
  const open = (settings: ChartSettings): ChartHandle => {
    log.push(
      `abre ${settings.theme.font.family} ${settings.theme.text} ${settings.option.series.length}`,
    );
    return {
      setOption: (option) => log.push(`datos ${option.series.length}`),
      setTheme: (next) => log.push(`tema ${next.font.family} ${next.text}`),
      resize: () => log.push("mide"),
      repaint: () => log.push("pinta"),
      point: (index) => log.push(`señala ${index}`),
      heightOf: () => null,
      valueAt: () => null,
      dispose: () => log.push("suelta"),
    };
  };
  const settings = {
    theme,
    option: FIXTURES.line,
    values: MARKED,
    language: "es",
    motion: false,
  } as const;
  const handle = chartAfterFonts(settings, open, () => faces);
  return { handle, log };
}

const drawn = (family: string, text = base.text) => `abre ${family} ${text} 2`;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("con qué letra se puede dibujar", () => {
  it("la lista entera si todo está: letras del sistema y caras cargadas", () => {
    expect(drawableFamily(LIST, [])).toBe(LIST);
    expect(drawableFamily(LIST, [face("Prueba", "loaded"), face("Otra")])).toBe(LIST);
  });

  it.each(["unloaded", "loading", "error"])("sin la familia que está en %s", (status) => {
    expect(drawableFamily(LIST, [face("Prueba", status)])).toBe("monospace");
  });

  it("reconoce el nombre con comillas, con comas dentro y con otras mayúsculas", () => {
    const list = `'Dos, Palabras', "Prueba", monospace`;
    expect(drawableFamily(list, [face('"PRUEBA"'), face("dos, palabras", "loaded")])).toBe(
      `'Dos, Palabras', monospace`,
    );
  });

  it("fuera toda la familia si falta una sola de sus caras", () => {
    expect(drawableFamily(LIST, [face("Prueba", "loaded"), face("Prueba")])).toBe("monospace");
  });

  it("la genérica si no queda ninguna", () => {
    expect(drawableFamily("Prueba", [face("Prueba")])).toBe(LAST_RESORT_FAMILY);
  });

  it("pide todas las caras que faltan, y no vuelve a pedir una que falló", () => {
    const [one, two, broken] = [face("Prueba"), face("Prueba", "loading"), face("Prueba", "error")];
    expect(pendingFonts(LIST, [one, two, broken, face("Otra")])).not.toBeNull();
    expect([one, two, broken].map((f) => f.load.mock.calls.length)).toEqual([1, 1, 0]);
    expect(pendingFonts(LIST, [broken, face("Prueba", "loaded")])).toBeNull();
  });
});

describe("un gráfico que espera su letra", () => {
  it("con una letra del sistema se dibuja al instante", () => {
    expect(recorded([]).log).toEqual([drawn(LIST)]);
  });

  it("no se dibuja hasta que llega, y se dibuja con ella", async () => {
    const font = face("Prueba");
    const { log } = recorded([font]);
    await vi.advanceTimersByTimeAsync(FONT_WAIT_MS - 1);
    expect(log).toEqual([]);
    await font.arrives();
    expect(log).toEqual([drawn(LIST)]);
    await vi.advanceTimersByTimeAsync(FONT_WAIT_MS);
    expect(log).toEqual([drawn(LIST)]);
  });

  it("si la carga falla, dibuja sin esa familia y no vuelve a ella", async () => {
    const font = face("Prueba");
    const { handle, log } = recorded([font]);
    await font.breaks();
    handle.setTheme(themed(LIST, base.grid));
    await vi.advanceTimersByTimeAsync(FONT_WAIT_MS);
    expect(log).toEqual([drawn("monospace"), `tema monospace ${base.grid}`]);
  });

  it("si la carga no termina, dibuja sin ella al cumplirse el plazo", async () => {
    const { log } = recorded([face("Prueba")]);
    await vi.advanceTimersByTimeAsync(FONT_WAIT_MS);
    expect(log).toEqual([drawn("monospace")]);
  });

  it("y si llega después, redibuja con ella", async () => {
    const font = face("Prueba");
    const { log } = recorded([font]);
    await vi.advanceTimersByTimeAsync(FONT_WAIT_MS);
    await font.arrives();
    expect(log).toEqual([drawn("monospace"), `tema ${LIST} ${base.text}`]);
  });

  it("cambiar de tema con la misma letra no vuelve a empezar el plazo", async () => {
    const { handle, log } = recorded([face("Prueba")]);
    await vi.advanceTimersByTimeAsync(FONT_WAIT_MS - 1);
    handle.setTheme(themed(LIST, base.grid));
    expect(log).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(log).toEqual([drawn("monospace", base.grid)]);
    // Past the deadline, a mode change is seen at once.
    handle.setTheme(themed(LIST, base.axis));
    expect(log.at(-1)).toBe(`tema monospace ${base.axis}`);
  });

  it("al cambiar a una letra que falta, deja el dibujo anterior hasta que llega", async () => {
    const font = face("Prueba");
    const { handle, log } = recorded([font], themed("serif"));
    handle.setTheme(themed(LIST));
    expect(log).toEqual([drawn("serif")]);
    await font.arrives();
    expect(log).toEqual([drawn("serif"), `tema ${LIST} ${base.text}`]);
  });

  it("una letra que llega para un tema que ya no es el activo no redibuja", async () => {
    const font = face("Prueba");
    const { handle, log } = recorded([font], themed("serif"));
    handle.setTheme(themed(LIST));
    handle.setTheme(themed("cursive"));
    await font.arrives();
    await vi.advanceTimersByTimeAsync(FONT_WAIT_MS);
    expect(log).toEqual([drawn("serif"), `tema cursive ${base.text}`]);
  });

  it("con datos nuevos mientras espera, dibuja los nuevos", async () => {
    const font = face("Prueba");
    const { handle, log } = recorded([font]);
    handle.setOption(FIXTURES.pie);
    await font.arrives();
    expect(log).toEqual([`abre ${LIST} ${base.text} 1`]);
  });

  it("soltado mientras espera, no se dibuja", async () => {
    const font = face("Prueba");
    const { handle, log } = recorded([font]);
    handle.resize();
    handle.dispose();
    await font.arrives();
    await vi.advanceTimersByTimeAsync(FONT_WAIT_MS);
    expect(log).toEqual([]);
  });

  it("rechaza al instante una opción que no se dibuja, aunque la letra falte", () => {
    const { handle } = recorded([face("Prueba")]);
    const styled = { series: [{ type: "bar" as const, itemStyle: {} }] };
    expect(() => handle.setOption(styled)).toThrow(ChartOptionError);
    expect(() =>
      chartAfterFonts(
        { theme: themed(LIST), option: styled, values: MARKED, language: "es", motion: false },
        () => handle,
        () => [face("Prueba")],
      ),
    ).toThrow(ChartOptionError);
  });
});

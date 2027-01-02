/** A chart goes on canvas: to read it each text painted on it is noted, and where. */
import type { Page } from "./fixtures";

/** A point of the canvas, in page pixels, from its top left corner. */
export interface Lugar {
  x: number;
  y: number;
}

/** Notes the texts painted in each chart, without repeating them, and the last place of each. */
export async function anotarTextos(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const pintados = new Map<string, Set<string>>();
    const lugares = new Map<string, Map<string, { x: number; y: number }>>();
    Reflect.set(window, "__pintados", pintados);
    Reflect.set(window, "__lugares", lugares);
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (...args) {
      const figura = this.canvas.closest?.("figure")?.getAttribute("aria-label");
      if (figura) {
        const texto = String(args[0]);
        const textos = pintados.get(figura) ?? new Set<string>();
        textos.add(texto);
        pintados.set(figura, textos);
        // The point goes through the canvas transform (screen scale included) and then from canvas
        // pixels to page pixels.
        const punto = this.getTransform().transformPoint(new DOMPoint(args[1], args[2]));
        const caja = this.canvas.getBoundingClientRect();
        const enFigura = lugares.get(figura) ?? new Map<string, { x: number; y: number }>();
        enFigura.set(texto, {
          x: (punto.x * caja.width) / this.canvas.width,
          y: (punto.y * caja.height) / this.canvas.height,
        });
        lugares.set(figura, enFigura);
      }
      return original.apply(this, args);
    };
  });
}

/** The texts painted in a chart, with non-breaking spaces as spaces. */
export function textos(page: Page, figura: string): Promise<string[]> {
  return page.evaluate((nombre) => {
    const pintados = Reflect.get(window, "__pintados") as Map<string, Set<string>>;
    return [...(pintados.get(nombre) ?? [])].map((texto) => texto.replace(/\u00a0/g, " "));
  }, figura);
}

/** Where a text of a chart was last painted, from the corner of its canvas. */
export function lugarDe(page: Page, figura: string, texto: string): Promise<Lugar | null> {
  return page.evaluate(
    ([nombre, buscado]) => {
      const lugares = Reflect.get(window, "__lugares") as Map<string, Map<string, Lugar>>;
      return lugares.get(nombre)?.get(buscado) ?? null;
    },
    [figura, texto] as const,
  );
}

/** A box of the page, in pixels, from its top left corner. */
export interface Caja {
  izquierda: number;
  arriba: number;
  derecha: number;
  abajo: number;
}

/** Whether two boxes touch: they share more than an edge. */
export function seTocan(a: Caja, b: Caja): boolean {
  return (
    a.izquierda < b.derecha && b.izquierda < a.derecha && a.arriba < b.abajo && b.arriba < a.abajo
  );
}

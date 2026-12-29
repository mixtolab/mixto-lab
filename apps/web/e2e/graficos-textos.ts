/** A chart goes on canvas: to read it each text painted on it is noted, and where. */
import type { Locator } from "@playwright/test";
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

/**
 * What is painted in the last frame of a canvas: each text with the box of its ink, and each fill
 * (a rectangle, a point, the bar of a scale) with that of its figure. `degradado` says whether the
 * fill is a gradient: that is how the bar of a heatmap's scale is painted.
 */
export interface Dibujo {
  textos: { texto: string; caja: Caja }[];
  rellenos: { degradado: boolean; caja: Caja }[];
}

/**
 * Notes what is painted on each canvas, frame by frame: a canvas that is wiped whole starts a new
 * frame. The boxes come from the canvas transform and from what the canvas itself measures of each
 * text, in page pixels: it is what is seen, not what was calculated in Node.
 */
export async function anotarDibujo(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Caja = { izquierda: number; arriba: number; derecha: number; abajo: number };
    type Cuadro = {
      textos: { texto: string; caja: Caja }[];
      rellenos: { degradado: boolean; caja: Caja }[];
      camino: Caja | null;
      /**
       * Where the canvas was on the screen when the frame started: the boxes are measured from there.
       */
      origen: { x: number; y: number };
    };
    const cuadros = new WeakMap<HTMLCanvasElement, Cuadro>();
    Reflect.set(window, "__cuadros", cuadros);
    const vacio = (canvas: HTMLCanvasElement): Cuadro => {
      const lienzo = canvas.getBoundingClientRect();
      return { textos: [], rellenos: [], camino: null, origen: { x: lienzo.left, y: lienzo.top } };
    };
    const cuadro = (canvas: HTMLCanvasElement): Cuadro => {
      const hay = cuadros.get(canvas);
      if (hay) return hay;
      const nuevo = vacio(canvas);
      cuadros.set(canvas, nuevo);
      return nuevo;
    };
    const enPagina = (contexto: CanvasRenderingContext2D, x: number, y: number) => {
      const punto = contexto.getTransform().transformPoint(new DOMPoint(x, y));
      const lienzo = contexto.canvas.getBoundingClientRect();
      return {
        x: lienzo.left + (punto.x * lienzo.width) / contexto.canvas.width,
        y: lienzo.top + (punto.y * lienzo.height) / contexto.canvas.height,
      };
    };
    const cajaDe = (puntos: { x: number; y: number }[]): Caja => ({
      izquierda: Math.min(...puntos.map((p) => p.x)),
      arriba: Math.min(...puntos.map((p) => p.y)),
      derecha: Math.max(...puntos.map((p) => p.x)),
      abajo: Math.max(...puntos.map((p) => p.y)),
    });
    const sumar = (contexto: CanvasRenderingContext2D, puntos: [number, number][]) => {
      const actual = cuadro(contexto.canvas);
      const nueva = cajaDe(puntos.map(([x, y]) => enPagina(contexto, x, y)));
      const antes = actual.camino;
      actual.camino = antes
        ? cajaDe([
            { x: antes.izquierda, y: antes.arriba },
            { x: antes.derecha, y: antes.abajo },
            { x: nueva.izquierda, y: nueva.arriba },
            { x: nueva.derecha, y: nueva.abajo },
          ])
        : nueva;
    };
    const proto = CanvasRenderingContext2D.prototype;
    const { clearRect, beginPath, moveTo, lineTo, rect, arc, fill, fillRect, fillText } = proto;
    proto.clearRect = function (x, y, w, h) {
      if (x <= 0 && y <= 0 && x + w >= this.canvas.width && y + h >= this.canvas.height)
        cuadros.set(this.canvas, vacio(this.canvas));
      return clearRect.call(this, x, y, w, h);
    };
    proto.beginPath = function () {
      cuadro(this.canvas).camino = null;
      return beginPath.call(this);
    };
    proto.moveTo = function (x, y) {
      sumar(this, [[x, y]]);
      return moveTo.call(this, x, y);
    };
    proto.lineTo = function (x, y) {
      sumar(this, [[x, y]]);
      return lineTo.call(this, x, y);
    };
    proto.rect = function (x, y, w, h) {
      sumar(this, [
        [x, y],
        [x + w, y + h],
      ]);
      return rect.call(this, x, y, w, h);
    };
    proto.arc = function (x, y, r, ...resto) {
      sumar(this, [
        [x - r, y - r],
        [x + r, y + r],
      ]);
      return arc.call(this, x, y, r, ...resto);
    };
    proto.fill = function (
      ...args:
        | [fillRule?: CanvasFillRule | undefined]
        | [path: Path2D, fillRule?: CanvasFillRule | undefined]
    ) {
      const actual = cuadro(this.canvas);
      if (actual.camino && args.length === 0)
        actual.rellenos.push({
          degradado: this.fillStyle instanceof CanvasGradient,
          caja: actual.camino,
        });
      return Reflect.apply(fill, this, args);
    };
    proto.fillRect = function (x, y, w, h) {
      cuadro(this.canvas).rellenos.push({
        degradado: this.fillStyle instanceof CanvasGradient,
        caja: cajaDe([enPagina(this, x, y), enPagina(this, x + w, y + h)]),
      });
      return fillRect.call(this, x, y, w, h);
    };
    proto.fillText = function (texto, x, y, ...resto) {
      const medida = this.measureText(String(texto));
      cuadro(this.canvas).textos.push({
        texto: String(texto).replace(/ /g, " "),
        caja: cajaDe([
          enPagina(this, x - medida.actualBoundingBoxLeft, y - medida.actualBoundingBoxAscent),
          enPagina(this, x + medida.actualBoundingBoxRight, y + medida.actualBoundingBoxDescent),
        ]),
      });
      return fillText.call(this, texto, x, y, ...resto);
    };
  });
}

/** What is painted in the last frame of the canvases of an element (a cell of the page). */
export function dibujoDe(lugar: Locator): Promise<Dibujo> {
  return lugar.evaluate((elemento) => {
    const cuadros = Reflect.get(window, "__cuadros") as WeakMap<HTMLCanvasElement, Dibujo>;
    const dibujo: Dibujo = { textos: [], rellenos: [] };
    for (const lienzo of elemento.querySelectorAll("canvas")) {
      const cuadro = cuadros.get(lienzo);
      if (!cuadro) continue;
      dibujo.textos.push(...cuadro.textos);
      dibujo.rellenos.push(...cuadro.rellenos);
    }
    return dibujo;
  });
}

/**
 * What is painted in the last frame of the first canvas of an element, with the boxes measured from
 * the corner of the canvas: it serves to click on what is painted even if the page moved after
 * painting it (`locator.click({ position })` on the canvas).
 */
export function dibujoEnLienzo(lugar: Locator): Promise<Dibujo> {
  return lugar.evaluate((elemento) => {
    type Origen = { origen: { x: number; y: number } };
    const cuadros = Reflect.get(window, "__cuadros") as WeakMap<HTMLCanvasElement, Dibujo & Origen>;
    const lienzo = elemento.querySelector("canvas");
    const cuadro = lienzo ? cuadros.get(lienzo) : undefined;
    if (!cuadro) return { textos: [], rellenos: [] };
    const { x, y } = cuadro.origen;
    const mover = (caja: Caja): Caja => ({
      izquierda: caja.izquierda - x,
      arriba: caja.arriba - y,
      derecha: caja.derecha - x,
      abajo: caja.abajo - y,
    });
    return {
      textos: cuadro.textos.map((t) => ({ texto: t.texto, caja: mover(t.caja) })),
      rellenos: cuadro.rellenos.map((r) => ({ degradado: r.degradado, caja: mover(r.caja) })),
    };
  });
}

/** Whether two boxes touch: they share more than an edge. */
export function seTocan(a: Caja, b: Caja): boolean {
  return (
    a.izquierda < b.derecha && b.izquierda < a.derecha && a.arriba < b.abajo && b.arriba < a.abajo
  );
}

/** The pairs of painted texts that step on each other, to say them in the error. */
export function textosQueSePisan(dibujo: Dibujo): string[] {
  const pares: string[] = [];
  dibujo.textos.forEach((uno, i) => {
    for (const otro of dibujo.textos.slice(i + 1))
      if (seTocan(uno.caja, otro.caja)) pares.push(`«${uno.texto}» y «${otro.texto}»`);
  });
  return pares;
}

/** Un gráfico va en lienzo: para leerlo se anota cada texto que se pinta en él, y dónde. */
import type { Locator } from "@playwright/test";
import type { Page } from "./fixtures";

/** Un punto del lienzo, en píxeles de la página, desde su esquina de arriba a la izquierda. */
export interface Lugar {
  x: number;
  y: number;
}

/** Anota los textos pintados en cada gráfico, sin repetirlos, y el último lugar de cada uno. */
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
        // El punto pasa por la transformación del lienzo (la escala de la pantalla incluida) y
        // luego de píxeles del lienzo a píxeles de la página.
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

/** Los textos pintados en un gráfico, con los espacios que no se cortan como espacios. */
export function textos(page: Page, figura: string): Promise<string[]> {
  return page.evaluate((nombre) => {
    const pintados = Reflect.get(window, "__pintados") as Map<string, Set<string>>;
    return [...(pintados.get(nombre) ?? [])].map((texto) => texto.replace(/\u00a0/g, " "));
  }, figura);
}

/** Dónde se pintó por última vez un texto de un gráfico, desde la esquina de su lienzo. */
export function lugarDe(page: Page, figura: string, texto: string): Promise<Lugar | null> {
  return page.evaluate(
    ([nombre, buscado]) => {
      const lugares = Reflect.get(window, "__lugares") as Map<string, Map<string, Lugar>>;
      return lugares.get(nombre)?.get(buscado) ?? null;
    },
    [figura, texto] as const,
  );
}

/** Una caja de la página, en píxeles, desde su esquina de arriba a la izquierda. */
export interface Caja {
  izquierda: number;
  arriba: number;
  derecha: number;
  abajo: number;
}

/**
 * Lo pintado en el último cuadro de un lienzo: cada texto con la caja de su tinta, y cada relleno
 * (un rectángulo, un punto, la barra de una escala) con la de su figura. `degradado` dice si el
 * relleno es un degradado: así se pinta la barra de la escala de un mapa de calor.
 */
export interface Dibujo {
  textos: { texto: string; caja: Caja }[];
  rellenos: { degradado: boolean; caja: Caja }[];
}

/**
 * Anota lo que se pinta en cada lienzo, cuadro por cuadro: un lienzo que se borra entero empieza
 * un cuadro nuevo. Las cajas salen de la transformación del lienzo y de lo que el propio lienzo
 * mide de cada texto, en píxeles de la página: es lo que se ve, no lo que se calculó en Node.
 */
export async function anotarDibujo(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Caja = { izquierda: number; arriba: number; derecha: number; abajo: number };
    type Cuadro = {
      textos: { texto: string; caja: Caja }[];
      rellenos: { degradado: boolean; caja: Caja }[];
      camino: Caja | null;
      /** Dónde estaba el lienzo en la pantalla al empezar el cuadro: las cajas se miden desde ahí. */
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

/** Lo pintado en el último cuadro de los lienzos de un elemento (una celda de la página). */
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
 * Lo pintado en el último cuadro del primer lienzo de un elemento, con las cajas medidas desde la
 * esquina del lienzo: sirve para hacer clic en lo pintado aunque la página se haya movido después
 * de pintarlo (`locator.click({ position })` sobre el lienzo).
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

/** Si dos cajas se tocan: comparten más que un borde. */
export function seTocan(a: Caja, b: Caja): boolean {
  return (
    a.izquierda < b.derecha && b.izquierda < a.derecha && a.arriba < b.abajo && b.arriba < a.abajo
  );
}

/** Los pares de textos pintados que se pisan, para decirlos en el error. */
export function textosQueSePisan(dibujo: Dibujo): string[] {
  const pares: string[] = [];
  dibujo.textos.forEach((uno, i) => {
    for (const otro of dibujo.textos.slice(i + 1))
      if (seTocan(uno.caja, otro.caja)) pares.push(`«${uno.texto}» y «${otro.texto}»`);
  });
  return pares;
}

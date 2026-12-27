/**
 * Los textos que se llaman como una clave de `Object.prototype` (ADR 0218). Un nombre de
 * serie, una pila, una categoría de los datos o una etiqueta los puede traer, y la librería los
 * usaba como clave de un objeto común: `__proto__` contaminaba `Object.prototype`,
 * `hasOwnProperty` hacía caer el dibujo y `constructor` dejaba barras sin dibujar.
 *
 * Lo comparten la prueba en Node (`hostile-text.test.ts`) y la de un navegador de verdad
 * (`hostile-text-browser.test.ts`). No importa nada de la librería: en el navegador va empaquetado.
 */
import type { ChartOption } from "../option";
import { FIXTURES } from "./fixtures";
import { DECLARED } from "./variants";

/** Cada clave propia de `Object.prototype`, con `__proto__` primero. */
export const HOSTILE_TEXTS: readonly string[] = [
  "__proto__",
  ...Object.getOwnPropertyNames(Object.prototype)
    .filter((key) => key !== "__proto__")
    .sort(),
];

/** Las claves que son textos que vienen de una persona o de los datos. */
const TEXT_KEYS = new Set(["name", "stack", "source", "target"]);
/** Las listas de textos: las categorías de un eje y los nombres de los valores de una caja. */
const TEXT_LISTS = new Set(["data", "dimensions"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Los textos distintos de una opción, en el orden en que aparecen. */
export function textsOf(option: ChartOption): string[] {
  const found = new Set<string>();
  const visit = (value: unknown, key: string, path: string): void => {
    if (typeof value === "string") {
      if (TEXT_KEYS.has(key)) found.add(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "string" && TEXT_LISTS.has(key)) found.add(item);
        else visit(item, key, path);
      }
      return;
    }
    if (!isRecord(value)) return;
    for (const [inner, child] of Object.entries(value)) {
      // Las claves de la selección de la leyenda son nombres de series.
      if (/(^|\.)legend\.selected$/.test(path)) found.add(inner);
      visit(child, inner, path === "" ? inner : `${path}.${inner}`);
    }
  };
  visit(option, "", "");
  return [...found];
}

/**
 * La misma opción con cada texto cambiado por otro, donde sea que esté: como valor y como clave.
 * Una clave nueva se define, no se asigna: `__proto__` queda como clave propia, como la deja
 * `JSON.parse` con lo que llega de un documento guardado.
 */
export function renamed(value: unknown, names: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return names.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => renamed(item, names));
  if (!isRecord(value)) return value;
  const copy: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    Object.defineProperty(copy, names.get(key) ?? key, {
      value: renamed(inner, names),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}

export interface HostileCase {
  readonly label: string;
  /**
   * Con cada texto hostil al revés (`__otorp__`): las mismas letras, del mismo ancho, que no son
   * clave de nada. Es lo que se tiene que dibujar igual.
   */
  readonly control: ChartOption;
  readonly hostile: ChartOption;
  /** Cada texto del caso con el que tiene en el control: `[control, hostil]`. */
  readonly pairs: ReadonlyArray<readonly [string, string]>;
}

const reversed = (text: string) => [...text].reverse().join("");

/** Cada gráfico de muestra de la capa: los de cada tipo de serie y los de sus declaraciones. */
export const SAMPLE_CHARTS: ReadonlyArray<readonly [string, ChartOption]> = [
  ...Object.entries(FIXTURES),
  ...Object.entries(DECLARED),
];

/**
 * Por cada gráfico de muestra, una vuelta por cada texto hostil: en la vuelta `r`, el texto `i`
 * del gráfico pasa a ser `HOSTILE_TEXTS[(i + r) % n]`. Al final de las vueltas cada texto del
 * gráfico fue cada una de las claves, en todo lugar donde está. Un gráfico con más textos que
 * claves va por tandas: en un mismo dibujo dos textos distintos no quedan iguales.
 */
export function hostileCases(): HostileCase[] {
  return SAMPLE_CHARTS.flatMap(([label, option]) => casesOf(label, option));
}

/** Los casos de un gráfico de muestra. */
export function casesOf(label: string, option: ChartOption): HostileCase[] {
  const cases: HostileCase[] = [];
  const size = HOSTILE_TEXTS.length;
  {
    const texts = textsOf(option);
    for (let from = 0; from < texts.length; from += size) {
      const batch = texts.slice(from, from + size);
      for (let round = 0; round < size; round += 1) {
        const names = new Map(
          batch.map((text, i) => [text, HOSTILE_TEXTS[(i + round) % size] ?? text] as const),
        );
        const twins = new Map([...names].map(([text, hostile]) => [text, reversed(hostile)]));
        cases.push({
          label: `${label}, textos ${from + 1} a ${from + batch.length}, vuelta ${round + 1}`,
          control: renamed(option, twins) as ChartOption,
          hostile: renamed(option, names) as ChartOption,
          pairs: batch.map((text) => [twins.get(text) ?? text, names.get(text) ?? text] as const),
        });
      }
    }
  }
  return cases;
}

/**
 * Lo que un dibujo no puede cambiar: las claves propias de los prototipos comunes, de la función
 * `Object` y de cada método de `Object.prototype`, y lo que hereda un objeto vacío.
 */
export function globalsSnapshot(): string {
  const methods = Object.getOwnPropertyNames(Object.prototype).flatMap((key) => {
    const value: unknown = Object.getOwnPropertyDescriptor(Object.prototype, key)?.value;
    return typeof value === "function" ? [value] : [];
  });
  const hosts: object[] = [
    Object.prototype,
    Object,
    Function.prototype,
    Array.prototype,
    String.prototype,
    ...methods,
  ];
  const own = hosts.map((host) =>
    Object.getOwnPropertyNames(host)
      .sort()
      .map((key) => `${key}:${typeof Object.getOwnPropertyDescriptor(host, key)?.value}`)
      .join(","),
  );
  const inherited: string[] = [];
  for (const key in {}) inherited.push(key);
  return [...own, `heredadas:${inherited.join(",")}`].join("|");
}

/** Las piezas que no son texto: un texto más largo mueve cosas, pero no quita ni pone piezas. */
export function shapesOf(svg: string): number {
  return (svg.match(/<(?:path|rect|circle|ellipse|polyline|polygon|line|image)\b/g) ?? []).length;
}

/**
 * Dónde queda cada pieza y con qué estilo, también los textos, pero no lo que dicen. Se compara con
 * el control, que tiene los mismos anchos: una banda corrida a otra categoría no quita ni pone
 * piezas, y contarlas no lo ve. Los números van redondeados: el ancho de un texto es una suma, y al
 * revés puede cambiar su último decimal.
 */
export function placesOf(svg: string): string {
  return svg
    .replace(/(<text\b[^>]*>)[^<]*/g, "$1")
    .replace(/-?\d+\.\d+/g, (number) => String(Math.round(Number(number) * 100) / 100));
}

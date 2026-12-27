/**
 * El arco del medidor: una media circunferencia que ocupa toda su caja, de `GAUGE_WIDTH` por
 * `GAUGE_HEIGHT`. La caja no son píxeles: el dibujo crece con su celda y los trazos conservan su
 * grosor (`vector-effect`), así que el arco pasa justo por el borde de la caja.
 */
export const GAUGE_WIDTH = 100;
export const GAUGE_HEIGHT = 50;
const CENTER_X = 50;
const CENTER_Y = 50;
const RADIUS = 50;

/** Una coordenada del dibujo, a dos decimales. No es un número que se muestre: va al trazo. */
const at = (n: number) => String(Math.round(n * 100) / 100);

/**
 * El trazo de la media circunferencia llena hasta `fraction` (de 0 a 1; lo que está fuera se
 * recorta). Nunca pasa de media circunferencia, así que el arco nunca es el largo. Con 0 no hay
 * trazo: un arco de largo cero no se dibuja bien.
 */
export function arcPath(fraction: number): string {
  const filled = Math.min(Math.max(fraction, 0), 1);
  if (filled === 0) return "";
  const x = CENTER_X - RADIUS * Math.cos(Math.PI * filled);
  const y = CENTER_Y - RADIUS * Math.sin(Math.PI * filled);
  return `M${at(CENTER_X - RADIUS)} ${at(CENTER_Y)} A${RADIUS} ${RADIUS} 0 0 1 ${at(x)} ${at(y)}`;
}

/** La media circunferencia entera, el fondo sobre el que se llena. */
export const TRACK_PATH = arcPath(1);

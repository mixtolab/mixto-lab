// K2 del ADR 0139: las líneas de prueba que esperan un rato o que leen el reloj dependen de
// cuánto tarde la máquina, y piden su razón. No son todos los plazos: un `{ timeout: 30_000 }` es un
// tope y no una espera, y comparar un número con otro no dice que sea un tiempo.

import { sinComentarios } from "./estatica.mjs";

// Armadas por partes, como las demás marcas: este archivo no las escribe enteras.
const DORMIR_SQL = ["pg", "sleep"].join("_");

/** Lo que se busca en el código, con las cadenas y los comentarios tapados. */
const EN_CODIGO = [
  ["espera", /\b(setTimeout|setInterval|waitForTimeout|sleep|delay)\s*\(/],
  [
    "tiempo medido",
    /\bDate\s*\.\s*now\s*\(|\bperformance\s*\.\s*now\s*\(|\bprocess\s*\.\s*(hrtime|uptime)\b|\bnew\s+Date\s*\(\s*\)\s*\.\s*(getTime|valueOf)\b/,
  ],
];
/**
 * Lo que va dentro de una cadena y se busca en la línea sin sus comentarios: la espera del SQL y el
 * módulo de esperas de node, que se puede importar con otro nombre (`setTimeout as pausa`).
 */
const EN_TEXTO = new RegExp(`\\b${DORMIR_SQL}\\w*\\s*\\(|["']node:timers/promises["']`);

/**
 * Qué clase de dependencia del reloj trae una línea, o null. `texto` es la línea como está y
 * `tapada` la misma con el contenido de cadenas, plantillas y comentarios tapado (`codigo.mjs`).
 */
export function dependeDelReloj(texto, tapada) {
  for (const [clase, patron] of EN_CODIGO) if (patron.test(tapada)) return clase;
  return EN_TEXTO.test(sinComentarios(texto)) ? "espera" : null;
}

// K1 del ADR 0139: una prueba nueva o cambiada que también pasa con el código de main no
// demuestra que sin el cambio falla, y pide su razón. Aquí se decide cuáles son; correrlas contra
// main lo hace la compuerta.

import { tramoDePrueba } from "./codigo.mjs";
import { sinComentarios } from "./estatica.mjs";
import { lineasAgregadas, mostrar } from "./git.mjs";

/**
 * Para un archivo de prueba del PR, dice si la prueba de una línea tiene dentro de su tramo alguna
 * línea que el PR agregó (sin contar líneas vacías ni comentarios).
 */
export function lineasTocadas({ cwd, main, punta, ruta, anterior }) {
  const tocadas = lineasAgregadas(cwd, main, punta, ruta, anterior)
    .filter((l) => sinComentarios(l.texto).trim() !== "")
    .map((l) => l.numero);
  if (tocadas.length === 0) return () => false;
  const lineas = mostrar(cwd, punta, ruta).split("\n");
  return (linea) => {
    if (linea === null) return true;
    const { desde, hasta } = tramoDePrueba(lineas, linea);
    return tocadas.some((n) => n >= desde && n <= hasta);
  };
}

/**
 * De lo que corrió contra el código de main, las pruebas que hay que declarar: las que pasaron y
 * son nuevas (su nombre no estaba en main) o cambiadas. `enMain(prueba)` dice si estaba;
 * `tocada(linea)`, si el PR cambió su tramo (con `null`, si cambió algo del archivo: de una prueba
 * sin línea no se puede decir que quedó igual, así que ante la duda se marca).
 */
export function pasanConMain({ pruebas, enMain, tocada }) {
  const marcadas = [];
  for (const prueba of pruebas) {
    if (prueba.estado !== "passed") continue;
    if (!enMain(prueba)) marcadas.push({ ...prueba, motivo: "es nueva" });
    else if (tocada(prueba.linea)) marcadas.push({ ...prueba, motivo: "el PR la cambia" });
  }
  return marcadas;
}

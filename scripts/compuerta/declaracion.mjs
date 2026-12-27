// Las declaraciones del PR (ADR 0119). El PR no escribe cifras: copia las líneas que la compuerta
// imprime y escribe solo la razón. Un texto del cuerpo de un PR es dato: se lee con una expresión
// fija y nunca se ejecuta.

export const TIPOS = [
  "cambia-conducta",
  "cambia-conducta-archivo",
  "quita",
  "quita-archivo",
  "afloja",
  "supresion",
  "config",
  "igual-con-main",
  "igual-con-main-archivo",
  "contra-si-misma",
  "reloj",
  "falla-con-carga",
  "falla-con-carga-archivo",
  "puerto",
  "residuo",
];

/** Los tipos que se pueden declarar por archivo entero, sin nombrar cada prueba. */
const POR_ARCHIVO = {
  "cambia-conducta": "cambia-conducta-archivo",
  quita: "quita-archivo",
  "igual-con-main": "igual-con-main-archivo",
  "falla-con-carga": "falla-con-carga-archivo",
};

/**
 * Una falla con la máquina cargada puede no repetirse. Su declaración no queda «sin uso» porque
 * esta vez la prueba pasó: basta con que lo que nombra haya corrido con carga. Marca esas
 * declaraciones como usadas y las devuelve. `corrieron` son los identificadores de las pruebas y
 * las rutas de los archivos que corrieron con carga.
 */
export function usarLasDeCarga(declaraciones, corrieron) {
  const limpios = {
    "falla-con-carga": new Set([...corrieron.pruebas].map(limpiarClave)),
    "falla-con-carga-archivo": new Set([...corrieron.archivos].map(limpiarClave)),
  };
  const usadas = declaraciones.filter((d) => limpios[d.tipo]?.has(d.clave));
  for (const d of usadas) d.usada = true;
  return usadas;
}

const RAZON_MINIMA = 8;
const BLOQUE = /```compuerta[^\n]*\n([\s\S]*?)```/g;
/** Una línea que abre un bloque: la marca al principio, no mencionada a mitad de una frase. */
const APERTURA = /^[ \t]*```compuerta/gm;

/** Un nombre de prueba puede traer " | ": se escribe " ¦ " para no confundirlo con la razón. */
export function limpiarClave(clave) {
  return clave.replaceAll(" | ", " ¦ ");
}

/** La línea que se pega en el PR, sin la razón. */
export function lineaParaPegar(tipo, clave) {
  return `${tipo}: ${limpiarClave(clave)} | `;
}

/** Lee los bloques `compuerta` de un texto. Devuelve las declaraciones y los errores de forma. */
export function leerDeclaraciones(texto) {
  const declaraciones = [];
  const errores = [];
  const bloques = [...(texto ?? "").matchAll(BLOQUE)];
  // Un bloque que se abre y no se cierra no se puede leer: no es lo mismo que no declarar nada.
  for (const apertura of (texto ?? "").matchAll(APERTURA)) {
    const leido = bloques.some(
      (b) =>
        apertura.index < b.index + b[0].length && apertura.index + apertura[0].length > b.index,
    );
    if (!leido) {
      const linea = texto.slice(0, apertura.index).split("\n").length;
      errores.push(`Un bloque compuerta quedó sin cerrar (línea ${linea} de la descripción)`);
    }
  }
  for (const bloque of bloques) {
    for (const cruda of bloque[1].split("\n")) {
      const linea = cruda.trim();
      if (linea === "" || linea.startsWith("#")) continue;
      const corte = /^([a-z-]+):\s+(.+?)\s+\|\s+(.*)$/.exec(linea);
      if (corte === null) {
        errores.push(`Declaración mal escrita (se espera "tipo: clave | razón"): ${linea}`);
        continue;
      }
      const [, tipo, clave, razon] = corte;
      if (!TIPOS.includes(tipo)) {
        errores.push(`Declaración de un tipo que no existe (${tipo}): ${linea}`);
        continue;
      }
      if (razon.trim().length < RAZON_MINIMA) {
        errores.push(`Declaración sin razón (escribe por qué, en una línea): ${linea}`);
        continue;
      }
      declaraciones.push({ tipo, clave, razon: razon.trim(), usada: false });
    }
  }
  return { declaraciones, errores };
}

/**
 * Cruza lo que la compuerta encontró con lo que el PR declaró. Cada hallazgo declarable pide una
 * línea exacta (o, para una prueba, la de su archivo entero). Una declaración que no corresponde a
 * ningún hallazgo es un error: no se pre-declara nada ni se deja basura de un PR anterior.
 */
export function cruzar(hallazgos, declaraciones) {
  const rojos = [];
  const declarados = [];
  for (const hallazgo of hallazgos) {
    const clave = limpiarClave(hallazgo.clave);
    const exacta = declaraciones.find((d) => d.tipo === hallazgo.tipo && d.clave === clave);
    const porArchivoTipo = POR_ARCHIVO[hallazgo.tipo];
    const porArchivo =
      porArchivoTipo === undefined || hallazgo.archivo === undefined
        ? undefined
        : declaraciones.find(
            (d) => d.tipo === porArchivoTipo && d.clave === limpiarClave(hallazgo.archivo),
          );
    const declaracion = exacta ?? porArchivo;
    if (declaracion === undefined) {
      rojos.push(
        `${hallazgo.mensaje}\n    Si es a propósito, pega en el cuerpo del PR (bloque compuerta) y ` +
          `escribe la razón:\n      ${lineaParaPegar(hallazgo.tipo, hallazgo.clave)}<razón>`,
      );
    } else {
      declaracion.usada = true;
      declarados.push({ hallazgo, declaracion });
    }
  }
  const sinUso = declaraciones
    .filter((d) => !d.usada)
    .map(
      (d) =>
        `Declaración sin uso (no corresponde a nada que la compuerta haya marcado): ${d.tipo}: ${d.clave}`,
    );
  return { rojos, declarados, sinUso };
}

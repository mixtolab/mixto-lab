// Lo que la compuerta guarda de una prueba que cae (ADR 0206). Sus árboles y lo que dejan
// las corridas viven en una carpeta temporal que se borra al terminar; sin esto, de una caída solo
// quedaba la primera línea del motivo y nadie podía ver qué pasó.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/**
 * Si la corrida de vitest de un paquete cayó en su fase: no terminó, no dejó informe, no se pudo
 * leer, su configuración apaga reglas o no dejó ninguna prueba. Con `fallasCuentan`, también una
 * prueba que no pasó o un archivo que no cargó. En la fase C no cuentan: ahí una prueba nueva que
 * falla con el código de main es lo que se espera.
 */
export function cayo(corrida, { fallasCuentan }) {
  if (corrida.noTermino || corrida.sinInforme || corrida.problema) return true;
  if (corrida.apagadas.length > 0 || corrida.pruebas.length === 0) return true;
  if (!fallasCuentan) return false;
  return corrida.archivosFallidos.length > 0 || corrida.pruebas.some((p) => p.estado !== "passed");
}

/**
 * Si un archivo de node:test cayó: no se pudo leer, no terminó o no dejó pruebas y, con
 * `fallasCuentan`, una de sus pruebas no pasó. Es lo de cada archivo que devuelve `correrNode`.
 */
export function cayoNode(archivo, { fallasCuentan }) {
  if (archivo.problema !== null || archivo.pruebas.length === 0) return true;
  return fallasCuentan && archivo.pruebas.some((p) => p.estado !== "passed");
}

/**
 * Dónde guardar, de lo que pidió quien la lanzó: `--guardar-en`, o si no, junto a `--cuerpo`. Con
 * una carpeta de `--guardar-en` que ya tiene algo, se guarda en una nueva dentro de ella, para no
 * mezclar corridas ni pisar nada. Sin ninguno de los dos, `null`: no hay dónde.
 */
export function carpetaParaGuardar(opciones) {
  const pedida = opciones["guardar-en"];
  if (pedida !== undefined) {
    const carpeta = resolve(pedida);
    mkdirSync(carpeta, { recursive: true });
    if (readdirSync(carpeta).length === 0) return carpeta;
    return mkdtempSync(join(carpeta, "corrida-"));
  }
  if (opciones.cuerpo !== undefined) {
    return mkdtempSync(join(dirname(resolve(opciones.cuerpo)), "compuerta-caidas-"));
  }
  return null;
}

/**
 * Copia las salidas de cada paquete que cayó (su informe, su reporte y su salida cruda) y de cada
 * archivo de node:test que cayó (su salida cruda), una carpeta por fase, y devuelve el motivo que lo dice. Solo se llama con el resultado en rojo.
 */
export function guardarCaidas(caidas, opciones) {
  const quienes = caidas.map((c) => `${c.fase}: ${c.paquete}`).join(", ");
  let destino;
  try {
    destino = carpetaParaGuardar(opciones);
    if (destino === null) {
      return (
        `La salida de las pruebas que cayeron (${quienes}) no se guardó: falta --guardar-en ` +
        "y no hay --cuerpo junto al que dejarla"
      );
    }
    for (const { fase, salidas } of caidas) {
      const carpetaDeFase = join(destino, fase);
      mkdirSync(carpetaDeFase, { recursive: true });
      for (const archivo of salidas.filter((s) => s !== null && existsSync(s))) {
        cpSync(archivo, join(carpetaDeFase, basename(archivo)));
      }
    }
  } catch (error) {
    return `La salida de las pruebas que cayeron (${quienes}) no se pudo guardar${destino ? ` en ${destino}` : ""}: ${error.message}`;
  }
  return `La salida de las pruebas que cayeron (${quienes}) quedó en ${destino}`;
}

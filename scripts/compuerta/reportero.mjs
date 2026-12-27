// El reportero de la compuerta (ADR 0119). Vitest lo carga por la línea de órdenes, desde la copia
// de main, junto al de JSON. Mira dos cosas que el informe JSON no trae y que las banderas solas no
// garantizan:
//
// - la configuración ya resuelta de cada proyecto: las banderas de la línea de órdenes no llegan a
//   los proyectos de `test.projects`, así que una configuración con proyectos dejaba sin efecto
//   "exigir aserciones" y "sin reintentos" sin que nada lo dijera;
// - cada prueba que pasó después de un reintento: una prueba puede pedir sus propios reintentos
//   (`{ retry: 3 }`), y eso gana a la bandera.
//
// - qué archivo y qué prueba empezaron y no terminaron, para el rastro de un paquete que se cuelga
//   (ADR 0129): con el informe JSON, vitest no escribe nada hasta el final, y un paquete colgado no
//   diría qué prueba tenía en marcha.
//
// - lo que las pruebas escriben con `console`, que el informe JSON tampoco trae: el aviso que una
//   prueba deja al caer se perdía justo dentro de la compuerta. Sale por la salida de
//   vitest, que la compuerta guarda con lo demás del paquete que cae (ADR 0206). Igual los errores
//   que no son de ninguna prueba (una promesa que nadie atrapó): vitest sale con 1 y nada decía por
//   qué.
//
// Escribe una línea de JSON por dato en el archivo que la compuerta le pasa. Si el archivo no
// trae la línea de ningún proyecto, la compuerta lo toma como que el reportero no corrió: rojo.
import { appendFileSync } from "node:fs";
import { relative } from "node:path";
import { inspect } from "node:util";

/** La variable por la que la compuerta le dice a este reportero dónde escribir. */
export const VARIABLE_DEL_REPORTE = "COMPUERTA_REPORTE";

const destino = process.env[VARIABLE_DEL_REPORTE];

function anotar(dato) {
  if (destino) appendFileSync(destino, `${JSON.stringify(dato)}\n`);
}

function reintentosDe(valor) {
  if (typeof valor === "number") return valor;
  return typeof valor?.count === "number" ? valor.count : 0;
}

/** Lo que vitest le agrega a lo que se lanzó. */
const DE_VITEST = new Set(["VITEST_TEST_NAME", "VITEST_TEST_PATH", "type"]);

/**
 * Qué se lanzó. Un `Error` llega con su nombre; un texto o un número, solo en `message`; un objeto,
 * con sus campos sueltos.
 */
function queFue(error) {
  if (typeof error.name === "string") return `${error.name}: ${error.message}`;
  const campos = Object.fromEntries(Object.entries(error).filter(([c]) => !DE_VITEST.has(c)));
  const soloTexto = Object.keys(campos).every((c) => c === "message");
  return `se lanzó ${inspect(soloTexto ? campos.message : campos, { breakLength: Infinity })}`;
}

export default class ReporteroDeLaCompuerta {
  onInit(vitest) {
    this.vitest = vitest;
    for (const proyecto of vitest.projects ?? []) {
      const config = proyecto.config ?? {};
      anotar({
        tipo: "proyecto",
        nombre: String(proyecto.name ?? ""),
        exigeAserciones: config.expect?.requireAssertions === true,
        reintentos: reintentosDe(config.retry),
        dejaAislar: config.allowOnly !== false,
        aLaVez: config.sequence?.concurrent === true,
      });
    }
  }

  onUserConsoleLog(escrito) {
    const de =
      escrito.taskId === undefined
        ? undefined
        : this.vitest?.state.getReportedEntityById(escrito.taskId);
    const quien = de?.fullName ?? de?.relativeModuleId ?? "fuera de una prueba";
    const salida = escrito.type === "stderr" ? process.stderr : process.stdout;
    salida.write(`[${quien}] ${escrito.content.replace(/\n?$/, "\n")}`);
  }

  onTestRunEnd(_modulos, errores) {
    for (const error of errores) if (error.stack) process.stderr.write(`${error.stack}\n`);
    // Lo último, una línea por error: la compuerta muestra solo el final de la salida.
    for (const error of errores) {
      const archivo = error.VITEST_TEST_PATH;
      const donde = archivo ? ` en ${relative(this.vitest.config.root, archivo)}` : "";
      // Recortada: un mensaje largo dejaría fuera del final el archivo y los demás errores.
      const que = queFue(error)
        .replace(/\s*\n\s*/g, " ")
        .slice(0, 300);
      process.stderr.write(`Error suelto${donde}: ${que}\n`);
    }
  }

  onTestModuleStart(modulo) {
    anotar({ tipo: "archivo-inicio", archivo: String(modulo.moduleId ?? "") });
  }

  onTestModuleEnd(modulo) {
    anotar({ tipo: "archivo-fin", archivo: String(modulo.moduleId ?? "") });
  }

  onTestCaseReady(prueba) {
    anotar({
      tipo: "prueba-inicio",
      archivo: String(prueba.module?.moduleId ?? ""),
      nombre: String(prueba.fullName ?? prueba.name ?? ""),
    });
  }

  onTestCaseResult(prueba) {
    anotar({
      tipo: "prueba-fin",
      archivo: String(prueba.module?.moduleId ?? ""),
      nombre: String(prueba.fullName ?? prueba.name ?? ""),
    });
    const medida = prueba.diagnostic?.();
    if (medida && medida.retryCount > 0) {
      anotar({
        tipo: "reintento",
        archivo: String(prueba.module?.moduleId ?? ""),
        nombre: String(prueba.fullName ?? prueba.name ?? ""),
        veces: medida.retryCount,
      });
    }
  }
}

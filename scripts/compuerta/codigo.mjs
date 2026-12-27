// Lo mínimo para leer el texto de una prueba sin depender de un analizador del árbol del PR (la
// compuerta corre desde una copia de main, sin dependencias). K1 del ADR 0139.

/** Después de qué una `/` abre una expresión regular y no es una división. */
const ANTES_DE_UNA_EXPRESION =
  /(^|[(,=:[!&|?{};+\-*%<>~^]|\b(return|typeof|case|in|of|new|delete|void|await|yield|throw))\s*$/;

/**
 * El mismo texto, del mismo largo y con las mismas líneas, con el contenido de las cadenas, las
 * plantillas, las expresiones regulares y los comentarios tapado: así un paréntesis o un `expect(`
 * escrito dentro de una cadena no cuenta. Una comilla o una `/` que no cierra en su línea no abre
 * nada (el apóstrofo de un texto JSX). Un comentario de bloque o una plantilla sin cerrar es un
 * error: ese archivo no se pudo leer.
 */
export function tapar(texto) {
  const salida = texto.split("");
  const tapa = (desde, hasta) => {
    for (let i = desde; i < hasta; i += 1) if (salida[i] !== "\n") salida[i] = "_";
  };

  /** El índice de la comilla que cierra en la misma línea, o -1. */
  const cierreEnLaLinea = (desde, cierre) => {
    let enClase = false;
    for (let i = desde; i < texto.length && texto[i] !== "\n"; i += 1) {
      if (texto[i] === "\\") i += 1;
      else if (cierre === "/" && texto[i] === "[") enClase = true;
      else if (cierre === "/" && texto[i] === "]") enClase = false;
      else if (texto[i] === cierre && !enClase) return i;
    }
    return -1;
  };

  /** Recorre código desde `i`; dentro de `${…}` vuelve al llegar a su llave de cierre. */
  const codigo = (i, enPlantilla) => {
    let llaves = 0;
    while (i < texto.length) {
      const c = texto[i];
      const par = texto.slice(i, i + 2);
      if (par === "//") {
        const fin = texto.indexOf("\n", i);
        const hasta = fin === -1 ? texto.length : fin;
        tapa(i, hasta);
        i = hasta;
      } else if (par === "/*") {
        const fin = texto.indexOf("*/", i + 2);
        if (fin === -1) throw new Error(`un comentario sin cerrar (línea ${lineaDe(texto, i)})`);
        tapa(i, fin + 2);
        i = fin + 2;
      } else if (c === '"' || c === "'") {
        const fin = cierreEnLaLinea(i + 1, c);
        if (fin === -1) i += 1;
        else {
          tapa(i + 1, fin);
          i = fin + 1;
        }
      } else if (c === "/" && ANTES_DE_UNA_EXPRESION.test(texto.slice(Math.max(0, i - 12), i))) {
        const fin = cierreEnLaLinea(i + 1, "/");
        if (fin === -1) i += 1;
        else {
          tapa(i + 1, fin);
          i = fin + 1;
        }
      } else if (c === "`") {
        i = plantilla(i);
      } else if (c === "{") {
        llaves += 1;
        i += 1;
      } else if (c === "}") {
        if (enPlantilla && llaves === 0) return i;
        llaves -= 1;
        i += 1;
      } else i += 1;
    }
    return i;
  };

  /** Desde la comilla invertida que abre; devuelve el índice que sigue a la que cierra. */
  const plantilla = (abre) => {
    let i = abre + 1;
    while (i < texto.length) {
      if (texto[i] === "\\") {
        tapa(i, Math.min(i + 2, texto.length));
        i += 2;
      } else if (texto[i] === "`") return i + 1;
      else if (texto.startsWith("${", i)) i = codigo(i + 2, true) + 1;
      else {
        tapa(i, i + 1);
        i += 1;
      }
    }
    throw new Error(`una plantilla sin cerrar (línea ${lineaDe(texto, abre)})`);
  };

  codigo(0, false);
  return salida.join("");
}

export function lineaDe(texto, indice) {
  let linea = 1;
  for (let i = 0; i < indice; i += 1) if (texto[i] === "\n") linea += 1;
  return linea;
}

/**
 * Los argumentos de la llamada cuyo paréntesis está en `abre`, cortados del texto original y sin
 * espacios, y dónde cierra. `null` si no cierra: no se pudo leer.
 */
function argumentos(texto, tapado, abre) {
  const lista = [];
  let hondo = 0;
  let desde = abre + 1;
  const sumar = (hasta) => {
    // Sin espacios solo para comparar: dos cadenas que difieren en un espacio no son iguales, así
    // que lo tapado (el contenido de las cadenas) se compara tal cual.
    let junto = "";
    for (let i = desde; i < hasta; i += 1) {
      const esEspacio = /\s/.test(texto[i]) && tapado[i] !== "_";
      const esComentario = tapado[i] === "_" && /^\s*$/.test(texto[i]);
      if (!esEspacio || esComentario) junto += texto[i];
    }
    if (junto !== "") lista.push(junto);
  };
  for (let i = abre; i < tapado.length; i += 1) {
    const c = tapado[i];
    if (c === "(" || c === "[" || c === "{") hondo += 1;
    else if (c === ")" || c === "]" || c === "}") {
      hondo -= 1;
      if (hondo === 0) {
        sumar(i);
        return { lista, cierra: i };
      }
    } else if (c === "," && hondo === 1) {
      sumar(i);
      desde = i + 1;
    }
  }
  return null;
}

const EXPECT = /(?<![\w$.])expect(?:\.soft)?\s*\(/g;
const COMPARA = /^\s*\.\s*(toBe|toEqual|toStrictEqual|toMatchObject)\s*\(/;
const ASSERT =
  /(?<![\w$.])assert(?:\.strict)?\.(equal|strictEqual|deepEqual|deepStrictEqual)\s*\(/g;

/**
 * Las aserciones de un archivo que comparan un valor consigo mismo (`expect(a.b).toBe(a.b)`,
 * `assert.equal(x, x)`): el texto de los dos lados es el mismo. Devuelve cada una con las líneas
 * que ocupa. Una llamada que no cierra es un error: ese archivo no se pudo leer.
 */
export function comparadasConsigoMismas(texto) {
  const tapado = tapar(texto);
  const encontradas = [];
  const leer = (abre) => {
    const leidos = argumentos(texto, tapado, abre);
    if (leidos === null) {
      throw new Error(`una aserción que no cierra (línea ${lineaDe(texto, abre)})`);
    }
    return leidos;
  };
  const anotar = (desde, hasta) =>
    encontradas.push({
      desde: lineaDe(texto, desde),
      hasta: lineaDe(texto, hasta),
      texto: texto
        .slice(desde, hasta + 1)
        .replace(/\s+/g, " ")
        .slice(0, 200),
    });
  for (const m of tapado.matchAll(EXPECT)) {
    const uno = leer(m.index + m[0].length - 1);
    const sigue = COMPARA.exec(tapado.slice(uno.cierra + 1));
    if (sigue === null) continue;
    const otro = leer(uno.cierra + sigue[0].length);
    const [medido] = uno.lista;
    const [esperado] = otro.lista;
    // También una condicional cuya última rama es lo esperado (`c ? x : a.b` contra `a.b`): por
    // esa rama se compara consigo mismo.
    const enUnaRama = medido?.includes("?") && medido.endsWith(`:${esperado}`);
    if (medido !== undefined && (medido === esperado || enUnaRama)) anotar(m.index, otro.cierra);
  }
  for (const m of tapado.matchAll(ASSERT)) {
    const { lista, cierra } = leer(m.index + m[0].length - 1);
    if (lista.length >= 2 && lista[0] === lista[1]) anotar(m.index, cierra);
  }
  return encontradas.sort((a, b) => a.desde - b.desde);
}

/**
 * Las líneas que ocupa la prueba que empieza en `linea` (la que dice vitest o node), contando desde
 * 1. Se apoya en la forma que deja el formato del repo: la prueba cierra en una línea con la misma
 * sangría que termina en `;`. En un `it.each`, la línea es la del cierre de la tabla y el tramo
 * sube hasta donde la tabla empieza. Si no se halla el cierre, el tramo llega al final del archivo:
 * ante la duda se marca de más.
 */
export function tramoDePrueba(lineas, linea) {
  const sangriaDe = (texto) => /^[ \t]*/.exec(texto)[0].length;
  let desde = linea;
  const primera = lineas[linea - 1] ?? "";
  const sangria = sangriaDe(primera);
  if (/^[ \t]*[\])`}]/.test(primera)) {
    while (desde > 1) {
      desde -= 1;
      const texto = lineas[desde - 1];
      if (sangriaDe(texto) === sangria && /^[ \t]*[\w$]/.test(texto)) break;
    }
  } else if (/\)\s*;\s*$/.test(primera)) {
    return { desde, hasta: linea };
  }
  for (let n = linea + 1; n <= lineas.length; n += 1) {
    const texto = lineas[n - 1];
    if (sangriaDe(texto) === sangria && /^[ \t]*[\])}].*;\s*$/.test(texto)) {
      return { desde, hasta: n };
    }
  }
  return { desde, hasta: lineas.length };
}

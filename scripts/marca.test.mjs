// La marca no tiene color: ni en los íconos que la app sirve ni en `docs/marca/logo/` (ADR 0143).
// Va aquí, con `node --test`, y no en las pruebas de la app: turbo no mira `docs/` para decidir si
// vuelve a correr, y daría por pasada una corrida vieja.
//
// Da rojo si no puede mirar: un archivo de una clase que no conoce, un PNG que no sabe leer o un
// color escrito donde no lo espera.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MARCA = join(ROOT, "docs/marca/logo");
const APP = join(ROOT, "apps/web/src/app");

/** El índigo descartado, #3d32e0. */
const INDIGO = [61, 50, 224];
/** Cuánto se puede alejar un color del índigo y seguir siéndolo: el dibujo redondea. */
const CERCA_DEL_INDIGO = 8;
/** Cuánto pueden separarse sus tres canales para que un color sea negro, gris o blanco. */
const SIN_COLOR = 6;
const COLORES_DE_UN_SVG = new Set(["#111214", "#ffffff"]);
/** Acabados de efecto, con colores propios: no se les exige ir sin color, solo no traer el índigo. */
const ACABADOS = "variantes/";

function archivos(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? archivos(join(dir, e.name)) : [join(dir, e.name)],
  );
}

const esIndigo = (rgb) => rgb.every((v, i) => Math.abs(v - INDIGO[i]) <= CERCA_DEL_INDIGO);

/** Los píxeles de un PNG de 8 bits sin entrelazado, como RGBA. Otra clase de PNG es un error. */
function pixelesDePng(bytes) {
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "no es un PNG");
  let cabecera;
  let paleta;
  let transparencia;
  const datos = [];
  for (let i = 8; i < bytes.length; ) {
    const largo = bytes.readUInt32BE(i);
    const tipo = bytes.toString("latin1", i + 4, i + 8);
    const cuerpo = bytes.subarray(i + 8, i + 8 + largo);
    if (tipo === "IHDR") cabecera = cuerpo;
    if (tipo === "PLTE") paleta = cuerpo;
    if (tipo === "tRNS") transparencia = cuerpo;
    if (tipo === "IDAT") datos.push(cuerpo);
    i += 12 + largo;
  }
  assert.ok(cabecera, "PNG sin cabecera");
  const ancho = cabecera.readUInt32BE(0);
  const alto = cabecera.readUInt32BE(4);
  const [bits, clase, , , entrelazado] = cabecera.subarray(8);
  const canales = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[clase];
  assert.ok(bits === 8 && canales && entrelazado === 0, `PNG que esta prueba no sabe leer`);
  // Una transparencia por color (sin canal propio) cambiaría lo que se ve y no se interpreta.
  assert.ok(!transparencia || clase === 3, "PNG que esta prueba no sabe leer: tRNS sin paleta");
  const crudo = inflateSync(Buffer.concat(datos));
  const fila = ancho * canales;
  assert.equal(crudo.length, (fila + 1) * alto, "PNG cortado o con datos de más");
  const salida = Buffer.alloc(ancho * alto * 4);
  let anterior = Buffer.alloc(fila);
  for (let y = 0; y < alto; y += 1) {
    const inicio = y * (fila + 1);
    const filtro = crudo[inicio];
    assert.ok(filtro <= 4, "PNG con un filtro desconocido");
    const linea = Buffer.from(crudo.subarray(inicio + 1, inicio + 1 + fila));
    for (let x = 0; x < fila; x += 1) {
      const a = x >= canales ? linea[x - canales] : 0;
      const b = anterior[x];
      const c = x >= canales ? anterior[x - canales] : 0;
      const p = a + b - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      linea[x] = (linea[x] + [0, a, b, (a + b) >> 1, paeth][filtro]) & 255;
    }
    for (let x = 0; x < ancho; x += 1) {
      const v = linea.subarray(x * canales, (x + 1) * canales);
      let rgba;
      if (clase === 0) rgba = [v[0], v[0], v[0], 255];
      if (clase === 2) rgba = [v[0], v[1], v[2], 255];
      if (clase === 4) rgba = [v[0], v[0], v[0], v[1]];
      if (clase === 6) rgba = [v[0], v[1], v[2], v[3]];
      if (clase === 3) {
        assert.ok(paleta && v[0] * 3 + 2 < paleta.length, "PNG con una paleta incompleta");
        const color = paleta.subarray(v[0] * 3, v[0] * 3 + 3);
        rgba = [...color, transparencia?.[v[0]] ?? 255];
      }
      salida.set(rgba, (y * ancho + x) * 4);
    }
    anterior = linea;
  }
  return { ancho, alto, rgba: salida };
}

/** Cuántos píxeles que se ven traen el índigo y cuántos tienen color. */
function contarColores(bytes) {
  const { rgba } = pixelesDePng(bytes);
  const cuenta = { visibles: 0, indigo: 0, conColor: 0 };
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) continue;
    const rgb = [rgba[i], rgba[i + 1], rgba[i + 2]];
    cuenta.visibles += 1;
    if (esIndigo(rgb)) cuenta.indigo += 1;
    // Pesado por la opacidad, que es lo que se ve: en un borde casi transparente el redondeo
    // separa mucho los canales de un negro.
    const separacion = ((Math.max(...rgb) - Math.min(...rgb)) * rgba[i + 3]) / 255;
    if (separacion > SIN_COLOR) cuenta.conColor += 1;
  }
  return cuenta;
}

/** Los argumentos de una llamada que abre en `desde`, separados por las comas de su nivel. */
function argumentos(texto, desde) {
  const salida = [""];
  let abiertos = 0;
  for (let i = desde; i < texto.length; i += 1) {
    const c = texto[i];
    if (c === "(" || c === "{") abiertos += 1;
    if (c === ")" || c === "}") {
      if (abiertos === 0) break;
      abiertos -= 1;
    }
    if (c === "," && abiertos === 0) salida.push("");
    else salida[salida.length - 1] += c;
  }
  return salida;
}

/**
 * Dónde un texto escribe el índigo, en hexadecimal o con `rgb()`. En un `rgb()` armado con
 * cuentas, como `rgb(${Math.round(61-40*k)},…)`, mira el primer número de cada canal: así escribía
 * el índigo el bloque 3D, y buscar el hexadecimal no lo veía.
 */
function indigoEscrito(texto) {
  const hallado = [...texto.matchAll(/#3d32e0([0-9a-f]{2})?(?![0-9a-f])/gi)].map((m) => m[0]);
  for (const llamada of texto.matchAll(/\brgba?\(/gi)) {
    let partes = argumentos(texto, llamada.index + llamada[0].length);
    if (partes.length === 1) partes = partes[0].trim().split(/\s+/);
    const canales = partes.slice(0, 3).map((p) => Number(/\d+(\.\d+)?/.exec(p)?.[0] ?? Number.NaN));
    if (canales.length === 3 && esIndigo(canales)) {
      hallado.push(`${llamada[0]}${partes.join(",")})`);
    }
  }
  return hallado;
}

/** Los colores de un SVG que no son el negro ni el blanco de la marca. */
function coloresAjenos(svg) {
  const limpio = svg.replace(/<metadata>[\s\S]*<\/metadata>/g, "");
  const escritos = [
    ...limpio.matchAll(
      /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]*\)/gi,
    ),
    ...limpio.matchAll(/\b(?:fill|stroke|stop-color|flood-color|color)\s*=\s*"([^"]*)"/g),
    ...limpio.matchAll(/(?<![-\w])(?:fill|stroke|stop-color|flood-color|color)\s*:\s*([^;}"]+)/g),
  ].map((m) => (m[1] ?? m[0]).trim().toLowerCase());
  return escritos.filter((color) => color !== "none" && !COLORES_DE_UN_SVG.has(color));
}

const deMarca = archivos(MARCA).map((ruta) => ({
  ruta,
  nombre: relative(MARCA, ruta).replaceAll("\\", "/"),
}));

test("docs/marca/logo: solo archivos que esta prueba sabe mirar, y ninguno se llama índigo", () => {
  assert.ok(deMarca.length >= 15, `solo se ven ${deMarca.length} archivos`);
  const desconocidos = deMarca.filter(({ nombre }) => !/\.(png|svg|html)$/.test(nombre));
  assert.deepEqual(desconocidos, []);
  assert.deepEqual(
    deMarca.filter(({ nombre }) => /[ií]ndigo/i.test(nombre)).map((f) => f.nombre),
    [],
  );
});

test("docs/marca/logo: ningún SVG ni HTML escribe el índigo, en hexadecimal ni con rgb()", () => {
  const faltas = deMarca
    .filter(({ nombre }) => !nombre.endsWith(".png"))
    .flatMap(({ ruta, nombre }) =>
      indigoEscrito(readFileSync(ruta, "utf8")).map((color) => `${nombre}: ${color}`),
    );
  assert.deepEqual(faltas, []);
});

test("docs/marca/logo: ningún PNG pinta el índigo, y fuera de los acabados no hay color", () => {
  const faltas = [];
  for (const { ruta, nombre } of deMarca.filter((f) => f.nombre.endsWith(".png"))) {
    const cuenta = contarColores(readFileSync(ruta));
    assert.ok(cuenta.visibles > 0, `${nombre} no pinta nada`);
    if (cuenta.indigo > 0) faltas.push(`${nombre}: ${cuenta.indigo} píxeles índigo`);
    if (!nombre.startsWith(ACABADOS) && cuenta.conColor > 0) {
      faltas.push(`${nombre}: ${cuenta.conColor} píxeles con color`);
    }
  }
  assert.deepEqual(faltas, []);
});

test("los SVG de la marca y el de la pestaña solo usan el negro y el blanco", () => {
  const svg = [...deMarca.filter((f) => f.nombre.endsWith(".svg")).map((f) => f.ruta)];
  svg.push(join(APP, "icon.svg"));
  const faltas = svg.flatMap((ruta) =>
    coloresAjenos(readFileSync(ruta, "utf8")).map((c) => `${relative(ROOT, ruta)}: ${c}`),
  );
  assert.deepEqual(faltas, []);
});

/** Un ícono, para el marco de la app: lo es por su nombre, en cualquier carpeta de `app/`. */
const NOMBRE_DE_ICONO = /(^|\/)(favicon\.ico|(icon|apple-icon)\d*\.[a-z]+)$/;

test("la app sirve solo estos íconos, y ninguno trae color", () => {
  const iconos = archivos(APP)
    .map((ruta) => relative(APP, ruta).replaceAll("\\", "/"))
    .filter((nombre) => NOMBRE_DE_ICONO.test(nombre))
    .sort();
  // Un ícono nuevo (o uno armado con código) no pasa sin que se sume aquí cómo se revisa.
  assert.deepEqual(iconos, ["apple-icon.png", "icon.svg", "icon1.png", "icon2.png", "icon3.png"]);
  for (const nombre of iconos.filter((n) => n.endsWith(".png"))) {
    const cuenta = contarColores(readFileSync(join(APP, nombre)));
    assert.ok(cuenta.visibles > 0, `${nombre} no pinta nada`);
    assert.deepEqual([nombre, cuenta.indigo, cuenta.conColor], [nombre, 0, 0]);
  }
});

test("los PNG de la app son los mismos de docs/marca/logo/png", () => {
  for (const [copia, original] of [
    ["icon1.png", "favicon-16.png"],
    ["icon2.png", "favicon-32.png"],
    ["icon3.png", "favicon-48.png"],
    ["apple-icon.png", "apple-touch-icon-180.png"],
  ]) {
    assert.ok(
      readFileSync(join(APP, copia)).equals(readFileSync(join(MARCA, "png", original))),
      `${copia} no es igual a ${original}`,
    );
  }
});

test("el ícono de la pestaña lleva el símbolo de la marca, negro en claro y blanco en oscuro", () => {
  const trazo = (svg) => /<path[^>]* d="([^"]+)"/.exec(svg)?.[1];
  const icono = readFileSync(join(APP, "icon.svg"), "utf8");
  const simbolo = readFileSync(join(MARCA, "svg/mixto-simbolo-negro.svg"), "utf8");
  assert.ok(trazo(icono));
  assert.equal(trazo(icono), trazo(simbolo));
  assert.match(
    icono,
    /<style>path\{fill:#111214\}@media \(prefers-color-scheme:dark\)\{path\{fill:#ffffff\}\}<\/style>/,
  );
});

/** Un PNG de un píxel, RGBA, para probar la lectura sin depender de ningún archivo. */
function pngDeUnPixel(rgba) {
  const trozo = (tipo, cuerpo) => {
    const largo = Buffer.alloc(4);
    largo.writeUInt32BE(cuerpo.length);
    // La suma de control no se comprueba al leer.
    return Buffer.concat([largo, Buffer.from(tipo, "latin1"), cuerpo, Buffer.alloc(4)]);
  };
  const cabecera = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    trozo("IHDR", cabecera),
    trozo("IDAT", deflateSync(Buffer.from([0, ...rgba]))),
    trozo("IEND", Buffer.alloc(0)),
  ]);
}

test("las reglas reconocen lo que tienen que reconocer", () => {
  assert.deepEqual(contarColores(pngDeUnPixel([63, 52, 222, 255])), {
    visibles: 1,
    indigo: 1,
    conColor: 1,
  });
  assert.deepEqual(contarColores(pngDeUnPixel([17, 18, 20, 128])), {
    visibles: 1,
    indigo: 0,
    conColor: 0,
  });
  assert.throws(() => pixelesDePng(Buffer.from("no es un png")), /no es un PNG/);
  for (const malo of [
    'fill="#3d32e0"',
    "color:#3D32E0FF",
    "rgb(61,50,224)",
    "rgba(61, 50, 224, .5)",
    "rgb(61 50 224 / 50%)",
    // Como lo escribía el bloque 3D, con cada canal armado con una cuenta.
    ["rgb(", "{Math.round(61-40*k)},", "{Math.round(50-34*k)},", "{Math.round(224-120*k)})"].join(
      "$",
    ),
  ]) {
    assert.notDeepEqual(indigoEscrito(malo), [], malo);
  }
  assert.deepEqual(indigoEscrito("#111214 rgb(0,0,0) rgba(255,255,255,.45) #3d32e1a"), []);
  for (const malo of [
    '<path fill="#2563eb"/>',
    '<path fill="blue"/>',
    "<style>path{fill:rebeccapurple}</style>",
    '<stop stop-color="hsl(244 74% 54%)"/>',
  ]) {
    assert.notDeepEqual(coloresAjenos(malo), [], malo);
  }
  assert.deepEqual(coloresAjenos('<path fill="#ffffff"/><rect fill="#111214" stroke="none"/>'), []);
});

/**
 * A made-up file font for the walkthroughs, assembled here byte by byte: each character from U+0020
 * to U+00FF is the same block, much wider than a system letter. That way, what is measured with it
 * looks nothing like what is measured with another.
 */
const ANCHO = 1300;
const EM = 1000;
const PRIMERO = 0x20;
const ULTIMO = 0xff;

const u16 = (...valores: number[]) => {
  const b = Buffer.alloc(valores.length * 2);
  for (const [i, v] of valores.entries()) b.writeUInt16BE(v & 0xffff, i * 2);
  return b;
};
const u32 = (...valores: number[]) => {
  const b = Buffer.alloc(valores.length * 4);
  for (const [i, v] of valores.entries()) b.writeUInt32BE(v >>> 0, i * 4);
  return b;
};
const alineado = (b: Buffer) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
const suma = (b: Buffer) => {
  const lleno = alineado(b);
  let total = 0;
  for (let i = 0; i < lleno.length; i += 4) total = (total + lleno.readUInt32BE(i)) >>> 0;
  return total;
};

/** The block: a four-point outline. The first glyph, that of what is missing, goes empty. */
const BLOQUE = alineado(
  Buffer.concat([
    u16(1, 100, 0, 1100, 700),
    u16(3, 0),
    Buffer.from([1, 1, 1, 1]),
    u16(100, 0, 1000, 0),
    u16(0, 700, 0, -700),
  ]),
);

function cmap(): Buffer {
  const cuantos = ULTIMO - PRIMERO + 1;
  // Format 4, two segments: that of the characters, by table, and the closing one the format
  // demands.
  const cuerpo = Buffer.concat([
    u16(4, 4, 1, 0),
    u16(ULTIMO, 0xffff),
    u16(0),
    u16(PRIMERO, 0xffff),
    u16(0, 1),
    u16(4, 0),
    u16(...Array.from({ length: cuantos }, () => 1)),
  ]);
  const largo = cuerpo.length + 6;
  const subtabla = Buffer.concat([u16(4, largo, 0), cuerpo]);
  return Buffer.concat([u16(0, 1, 3, 1), u32(12), subtabla]);
}

function name(): Buffer {
  const textos = [
    [1, "MixtoPrueba"],
    [2, "Regular"],
    [4, "MixtoPrueba"],
    [6, "MixtoPrueba"],
  ] as const;
  const datos = textos.map(([id, texto]) => ({
    id,
    bytes: Buffer.from(texto, "utf16le").swap16(),
  }));
  let desde = 0;
  const registros = datos.map(({ id, bytes }) => {
    const registro = u16(3, 1, 0x409, id, bytes.length, desde);
    desde += bytes.length;
    return registro;
  });
  return Buffer.concat([
    u16(0, datos.length, 6 + datos.length * 12),
    ...registros,
    ...datos.map((d) => d.bytes),
  ]);
}

function os2(): Buffer {
  const b = Buffer.alloc(96);
  const pon = (en: number, v: number) => b.writeUInt16BE(v & 0xffff, en);
  pon(0, 4);
  pon(2, ANCHO);
  pon(4, 400);
  pon(6, 5);
  for (const en of [10, 12, 18, 20]) pon(en, 500);
  b.write("MXTO", 58, "ascii");
  pon(62, 0x40);
  pon(64, PRIMERO);
  pon(66, ULTIMO);
  pon(68, 800);
  pon(70, -200);
  pon(74, 800);
  pon(76, 200);
  pon(86, 500);
  pon(88, 700);
  return b;
}

/** The whole TrueType file. */
export function letraDePrueba(): Buffer {
  const head = Buffer.concat([
    u32(0x00010000, 0x00010000, 0, 0x5f0f3cf5),
    u16(3, EM),
    u32(0, 0, 0, 0),
    u16(0, -200, ANCHO, 800),
    // The last pair: `loca` in short format (0) and the glyph format.
    u16(0, 8, 2, 0, 0),
  ]);
  const hhea = Buffer.concat([
    u32(0x00010000),
    u16(800, -200, 0, ANCHO, 0, 0, 1100, 1, 0, 0, 0, 0, 0, 0, 0, 2),
  ]);
  const tablas: Array<[string, Buffer]> = [
    ["OS/2", os2()],
    ["cmap", cmap()],
    ["glyf", BLOQUE],
    ["head", head],
    ["hhea", hhea],
    ["hmtx", u16(ANCHO, 0, ANCHO, 100)],
    ["loca", u16(0, 0, BLOQUE.length / 2)],
    ["maxp", Buffer.concat([u32(0x00010000), u16(2, 4, 1, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0)])],
    ["name", name()],
    ["post", Buffer.concat([u32(0x00030000, 0), u16(-100, 50), u32(0, 0, 0, 0, 0)])],
  ];
  let desde = 12 + tablas.length * 16;
  const indice = tablas.map(([etiqueta, datos]) => {
    const entrada = Buffer.concat([
      Buffer.from(etiqueta, "ascii"),
      u32(suma(datos), desde, datos.length),
    ]);
    desde += alineado(datos).length;
    return entrada;
  });
  return Buffer.concat([
    u32(0x00010000),
    u16(tablas.length, 128, 3, tablas.length * 16 - 128),
    ...indice,
    ...tablas.map(([, datos]) => alineado(datos)),
  ]);
}

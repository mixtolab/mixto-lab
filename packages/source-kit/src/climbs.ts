/**
 * Si una ruta o un nombre escrito por una persona puede subir de carpeta. La usan los conectores
 * que arman una dirección con ese texto hacia un servidor que la persona elige (el de API y el de
 * archivo remoto): la regla es una sola.
 */

const PERCENT_ESCAPE = /^%[0-9a-f]{2}$/i;

/**
 * Si un carácter es un blanco: los espacios y controles (salvo el byte nulo, que corta el
 * segmento), `+`, que hay servicios que leen como espacio, y los blancos de Unicode (NBSP, BOM, el
 * espacio ideográfico y los demás que `\s` conoce, más NEL). Hay servidores y lectores de
 * direcciones que los quitan.
 */
function isBlank(char: string): boolean {
  const point = char.codePointAt(0) ?? 0;
  if ((point >= 0x01 && point <= 0x20) || point === 0x7f || point === 0x85) return true;
  return char === "+" || /^\s$/u.test(char);
}

/**
 * Cuántos caracteres del final de `out` son un blanco, o 0. Cada carácter es un byte decodificado
 * o un carácter de la ruta. Un blanco de Unicode puede llegar escrito en UTF-8, en dos o tres
 * bytes (`%C2%A0`, `%EF%BB%BF`); también cuenta suelto en un byte (`%A0`), como lo leería
 * Latin-1. Las formas alargadas de UTF-8 no cuentan (ADR 0156, "Lo que se supone").
 */
function blankAtEnd(out: readonly string[], nulIsBlank: boolean): number {
  const byteAt = (back: number) => out[out.length - back]?.codePointAt(0) ?? -1;
  const [b1, b2, b3] = [byteAt(3), byteAt(2), byteAt(1)];
  const continues = (byte: number) => byte >= 0x80 && byte <= 0xbf;
  if (b1 >= 0xe0 && b1 <= 0xef && continues(b2) && continues(b3)) {
    const point = ((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
    if (point >= 0x800 && isBlank(String.fromCodePoint(point))) return 3;
  }
  if (b2 >= 0xc2 && b2 <= 0xdf && continues(b3)) {
    const point = ((b2 & 0x1f) << 6) | (b3 & 0x3f);
    if (isBlank(String.fromCodePoint(point))) return 2;
  }
  const last = out[out.length - 1] ?? "";
  return isBlank(last) || (nulIsBlank && last === "\0") ? 1 : 0;
}

/**
 * La ruta como la leería un servicio que la decodifica y le quita los blancos, las veces que
 * haga falta y en cualquier orden: `%252F` y `%%32F` terminan en `/`, y `%2%20e` en `.`. Cada
 * byte sale como un carácter, sin mirar si forma UTF-8 válido, así que no falla con ningún texto.
 * Recorre la ruta una sola vez: lo que sale de un `%XX`, o lo que queda junto al quitar un
 * blanco, puede completar otro `%XX` o otro blanco con lo anterior, y se revisa en el acto. Ni `%`
 * ni un dígito hexadecimal son blancos ni pueden serlo, y ni `%` es un dígito hexadecimal: dos
 * pasos nunca se pisan, así que el orden no cambia los puntos y las barras que quedan. Cada paso
 * acorta lo leído, así que el recorrido es lineal en el largo de la ruta.
 *
 * El byte nulo corta el segmento para unos servidores y se quita para otros: con `nulIsBlank` se
 * lee de la segunda forma.
 */
function readAsService(path: string, nulIsBlank: boolean): string {
  const out: string[] = [];
  for (const char of path) {
    out.push(char);
    for (;;) {
      const blank = blankAtEnd(out, nulIsBlank);
      if (blank > 0) {
        out.splice(-blank, blank);
        continue;
      }
      const tail = out.slice(-3).join("");
      if (out.length < 3 || !PERCENT_ESCAPE.test(tail)) break;
      out.splice(-3, 3, String.fromCharCode(Number.parseInt(tail.slice(1), 16)));
    }
  }
  return out.join("");
}

/**
 * Si un segmento, ya sin blancos, puede leerse como `.` o `..`: se mira hasta el primer `;` (hay
 * servidores que quitan lo que sigue como parámetros del segmento), `?`, `#` o byte nulo.
 */
function isDotSegment(segment: string): boolean {
  const end = segment.search(/[;?#]|\0/);
  const name = end === -1 ? segment : segment.slice(0, end);
  return name === "." || name === "..";
}

/**
 * Si la ruta puede subir de carpeta para un servicio que la decodifica, y quizás le quita los
 * blancos, antes de resolver los puntos. Se mira la ruta leída del todo, partida por `/` y por
 * `\`, de las dos formas de tratar el byte nulo. Con eso alcanza para cualquier número y orden de
 * decodificaciones y recortes: los puntos y las barras que ya se ven a medio camino siguen ahí al
 * final, y lo que se quita al final ya no está. Una barra codificada que no deja ningún segmento
 * de puntos (`a%2Fb`) se acepta y viaja como se escribió (ADR 0156).
 */
export function climbs(path: string): boolean {
  return [false, true].some((nulIsBlank) =>
    readAsService(path, nulIsBlank).split(/[/\\]/).some(isDotSegment),
  );
}

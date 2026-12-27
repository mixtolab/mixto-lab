/**
 * Un archivo que vive afuera, visto como el contenido de una subida (`UploadedContent`): así lo lee
 * la misma lectura que un archivo subido, sin una copia.
 *
 * Cada vez que se pide el contenido se baja de nuevo. La lectura de texto lo recorre dos veces
 * cuando tiene que inferir los tipos (una para mirarlos, otra para entregar las filas), y entre una
 * descarga y la otra el archivo puede cambiar. Por eso todas las descargas de una lectura tienen
 * que dar los mismos bytes, y eso se comprueba antes de entregarlos:
 *
 * - El archivo se mira por bloques de `BLOCK_BYTES`, y de cada bloque se guarda su huella
 *   (SHA-256). La primera descarga que llega a un bloque fija su huella, y también dónde termina el
 *   archivo si llega al final.
 * - Una descarga que pasa por un bloque que ya tiene huella lo retiene hasta tenerlo entero, lo
 *   compara y solo entonces lo entrega. Si no coincide, si trae más de lo que tenía el archivo o si
 *   termina antes, falla con `unavailable` sin entregar ese bloque.
 *
 * Así lo que recibe la lectura es siempre lo de la primera descarga, aunque la segunda se corte
 * antes del final (cuando ya tiene las filas que se pidieron). Quien carga recibe el error y la
 * tabla anterior queda entera (la carga cambia la tabla solo si termina, ADR 0091): nunca queda una
 * tabla con los tipos de un archivo y las filas de otro.
 */
import { createHash } from "node:crypto";
import { SourceError, type UploadedContent } from "@mixto/connectors";
import type { Download } from "./provider";

/** El tamaño de un bloque: lo más que una descarga retiene antes de entregar. */
export const BLOCK_BYTES = 256 * 1024;

function changed(): SourceError {
  return new SourceError("unavailable", "The file changed while it was being read", {
    sourceMessage: "two downloads of the file during the same read were not the same: try again",
  });
}

export interface RemoteContent extends UploadedContent {
  /** Cuántas descargas se pidieron, para las pruebas. */
  readonly downloads: number;
}

function digestOf(parts: readonly Uint8Array[]): string {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest("hex");
}

/**
 * El archivo como contenido. `name` es el nombre del archivo (nunca la dirección: puede ser un
 * secreto) y `download` lo baja entero, una vez por llamado.
 */
export function remoteContent(name: string, download: () => Promise<Download>): RemoteContent {
  /** La huella de cada bloque, tal como lo vio la primera descarga que lo cerró. */
  const blocks: (string | undefined)[] = [];
  /** Cuántos bloques tiene el archivo, si una descarga llegó al final. */
  let blockCount: number | null = null;
  let size = 0;
  let downloads = 0;

  return {
    name,
    get size() {
      return size;
    },
    get downloads() {
      return downloads;
    },
    async *stream() {
      downloads += 1;
      const opened = await download();
      if (blockCount === null && opened.size !== null) size = opened.size;
      let index = 0;
      let bytes = 0;
      // El bloque que se está juntando: sus pedazos, cuántos bytes lleva y si ya tenía huella al
      // empezarlo (entonces se retiene hasta compararlo; si no, cada pedazo sale al llegar).
      let held: Uint8Array[] = [];
      let heldBytes = 0;
      let checked = false;
      /** Cierra el bloque: fija su huella o la compara. Lanza si el archivo cambió. */
      const close = (): Uint8Array[] => {
        const digest = digestOf(held);
        const known = blocks[index];
        if (known === undefined) blocks[index] = digest;
        else if (known !== digest) throw changed();
        const out = held;
        held = [];
        heldBytes = 0;
        index += 1;
        return out;
      };
      for await (const chunk of opened.body) {
        bytes += chunk.byteLength;
        let rest = chunk;
        while (rest.byteLength > 0) {
          if (heldBytes === 0) {
            // Un bloque más de los que tenía el archivo: creció entre una descarga y otra.
            if (blockCount !== null && index >= blockCount) throw changed();
            checked = blocks[index] !== undefined;
          }
          const room = BLOCK_BYTES - heldBytes;
          const piece = rest.byteLength <= room ? rest : rest.subarray(0, room);
          rest = rest.byteLength <= room ? new Uint8Array(0) : rest.subarray(room);
          held.push(piece);
          heldBytes += piece.byteLength;
          if (!checked) yield piece;
          if (heldBytes === BLOCK_BYTES) {
            const out = close();
            if (checked) yield* out;
          }
        }
      }
      // El final: lo que queda es el último bloque, más corto.
      if (heldBytes > 0) {
        const out = close();
        if (checked) yield* out;
      }
      if (blockCount === null) {
        blockCount = index;
        size = bytes;
      } else if (index !== blockCount) {
        // Terminó antes: el archivo se achicó.
        throw changed();
      }
    },
  };
}

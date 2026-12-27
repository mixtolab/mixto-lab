/**
 * Contrato del almacén de archivos. Toda implementación (disco, S3 y las que lleguen después)
 * cumple lo mismo y lo demuestra pasando la suite de conformidad de `@mixto/platform/testing`.
 *
 * Las claves forman un árbol de carpetas y archivos con reglas que valen igual en cualquier
 * sistema de archivos y en cualquier servicio:
 * - Solo minúsculas, dígitos, `_` y `-`, separados por `/`. Así ninguna clave choca con otra
 *   en un disco que no distingue mayúsculas.
 * - El último tramo es el nombre del archivo y lleva al menos un punto (`informe.csv`); las
 *   carpetas no llevan puntos. Así una clave nunca es a la vez archivo y carpeta.
 * - Nada empieza con punto ni con `/`, no hay tramos vacíos ni `..`: una clave no puede salir
 *   de su almacén.
 * - Hasta 512 caracteres, 16 tramos y 128 caracteres por tramo (los discos suelen aceptar
 *   hasta 255 por nombre).
 *
 * Quien guarda algo de un espacio de trabajo pone el espacio en la clave.
 */
import { AppError } from "@mixto/core";

export interface FileInfo {
  key: string;
  /** Tamaño en bytes. */
  size: number;
}

export interface FileStore {
  /** Guarda o reemplaza el archivo. Quien lee nunca ve un archivo a medio escribir. */
  put(key: string, body: Uint8Array): Promise<void>;
  /** El contenido del archivo, o `undefined` si no existe. */
  get(key: string): Promise<Uint8Array | undefined>;
  /** Borra el archivo. Borrar uno que no existe no es un error. */
  delete(key: string): Promise<void>;
  /**
   * Los archivos dentro de una carpeta y sus subcarpetas, ordenados por clave. La carpeta va
   * con `/` al final (`exportes/`); vacía lista todo el almacén.
   */
  list(folder?: string): Promise<FileInfo[]>;
  /**
   * Borra los restos de escrituras cortadas (un proceso que se cayó a mitad de `put`) más
   * viejos que `before`, y dice cuántos borró. Solo lo tienen los almacenes que pueden dejar
   * restos: el disco sí; S3 no, porque cada archivo se sube de una vez.
   */
  prune?(before: Date): Promise<number>;
}

export const MAX_FILE_KEY_LENGTH = 512;
export const MAX_FILE_KEY_SEGMENTS = 16;
export const MAX_FILE_KEY_SEGMENT_LENGTH = 128;

const FOLDER = /^[a-z0-9][a-z0-9_-]*$/;
const FILE = /^[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9][a-z0-9_-]*)+$/;

function invalid(reason: string, message: string): AppError {
  return new AppError("validation_failed", message, { details: { reason } });
}

export function isFileKey(key: string): boolean {
  if (key.length === 0 || key.length > MAX_FILE_KEY_LENGTH) return false;
  const segments = key.split("/");
  if (segments.length > MAX_FILE_KEY_SEGMENTS) return false;
  if (segments.some((s) => s.length > MAX_FILE_KEY_SEGMENT_LENGTH)) return false;
  const name = segments.pop() ?? "";
  return FILE.test(name) && segments.every((s) => FOLDER.test(s));
}

export function assertFileKey(key: string): void {
  if (!isFileKey(key)) {
    throw invalid(
      "invalid_file_key",
      "File key must be lowercase folders and a file name with an extension, like reports/2030/summary.csv",
    );
  }
}

/** Valida la carpeta de `list` y la devuelve normalizada ("" o terminada en `/`). */
export function assertFolder(folder: string | undefined): string {
  const value = folder ?? "";
  if (value === "") return "";
  const segments = value.split("/");
  const last = segments.pop();
  const ok =
    last === "" &&
    value.length <= MAX_FILE_KEY_LENGTH &&
    segments.length < MAX_FILE_KEY_SEGMENTS &&
    segments.every((s) => FOLDER.test(s) && s.length <= MAX_FILE_KEY_SEGMENT_LENGTH);
  if (!ok) {
    throw invalid(
      "invalid_file_folder",
      "Folder must be empty or lowercase folders ending with a slash, like reports/2030/",
    );
  }
  return value;
}

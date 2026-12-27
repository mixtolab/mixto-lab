/**
 * Lo que un proveedor de archivos le entrega al conector. Todo lo propio de un proveedor (cómo se
 * identifica, a qué servidores llama, cómo encuentra el archivo que se eligió y cómo lo baja, y qué
 * dice cada error) vive en un adaptador que cumple `FileProvider`; el resto del conector no sabe de
 * ningún proveedor. Sumar otro es escribir su adaptador y anotarlo en `providers/index.ts`.
 *
 * Un adaptador entrega los bytes del archivo tal como están: cómo se leen (texto separado o un libro
 * de Excel) lo decide la misma lectura que usa un archivo subido (`@mixto/source-kit`).
 */
import type {
  ConnectorField,
  ConnectorNetwork,
  FieldValues,
  NetworkTarget,
  WriteAccess,
} from "@mixto/connectors";

/** El archivo que se va a leer, ya revisado y sin haber tocado la red. */
export interface FileTarget {
  /**
   * El nombre del archivo, para saber su formato por la extensión. Nunca la dirección entera: un
   * enlace es un secreto.
   */
  readonly name: string;
}

/** Una descarga en curso: la respuesta ya llegó y su cuerpo se lee por trozos. */
export interface Download {
  /** El tamaño que anunció la fuente, si lo dijo. */
  readonly size: number | null;
  /** Los bytes, de principio a fin, sin pasar de `maxBytes`. Dejar de leer suelta la descarga. */
  readonly body: AsyncIterable<Uint8Array>;
}

/** La conexión ya abierta contra un proveedor. No guarda nada fuera de su memoria. */
export interface ProviderSession {
  /** A qué servidores va a llamar: la puerta a la red revisa cada destino antes de la prueba. */
  readonly targets: readonly NetworkTarget[];
  /**
   * Se identifica ante el proveedor. Falla con `authentication` si la credencial no sirve, y con
   * `unavailable` o `timeout` si no se llega. Devuelve `false` si con lo que hay no se puede saber
   * (un enlace a una carpeta sin archivo de prueba): el paso se salta.
   */
  authenticate(signal: AbortSignal): Promise<boolean>;
  /**
   * Comprueba que se puede leer lo elegido: el archivo de prueba, o la carpeta. Falla con
   * `permission` si la credencial no puede leerlo. Devuelve `false` si no hay con qué probarlo.
   */
  checkRead(signal: AbortSignal): Promise<boolean>;
  /**
   * Averigua si la credencial puede escribir. Solo para la prueba de conexión. Un proveedor que no
   * tiene cómo saberlo sin intentar escribir devuelve `unknown`.
   */
  checkWrite(signal: AbortSignal): Promise<WriteAccess>;
  /** Revisa el archivo que se pidió, sin tocar la red. Lanza `configuration` si no sirve. */
  targetOf(file: string): FileTarget;
  /**
   * Baja el archivo. Si pasa de `maxBytes`, falla con `limit_exceeded`: nunca entrega un archivo
   * cortado. Si no existe, `configuration`; si la credencial no puede leerlo, `permission`.
   */
  download(
    target: FileTarget,
    options: { readonly maxBytes: number | undefined; readonly signal: AbortSignal },
  ): Promise<Download>;
}

export interface FileProvider {
  /** Cómo se nombra en el campo `provider` de la conexión. */
  readonly id: string;
  /** Lee los datos de la conexión y arma la sesión. Lanza `configuration` si no sirven. */
  open(config: FieldValues, network: ConnectorNetwork): ProviderSession;
}

/** Los campos de la conexión de un proveedor, todos con `visibleWhen` por su `id`. */
export type ProviderFields = readonly ConnectorField[];

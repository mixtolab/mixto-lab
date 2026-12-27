/**
 * Lo que un proveedor de planillas en línea le entrega al conector. Todo lo propio de un
 * proveedor (cómo se identifica, a qué direcciones llama, cómo pide los valores de una hoja y qué
 * dice cada error) vive en un adaptador que cumple `SheetsProvider`; el resto del conector no sabe
 * de ningún proveedor. Sumar otro es escribir su adaptador y anotarlo en `providers.ts`.
 *
 * Un adaptador entrega las celdas ya como texto o vacías (`Cell`): es lo que lee la inferencia de
 * tipos de la tarea 17, la misma que usa una tabla de texto. Una fecha, una hora o una fecha con
 * hora entra como su texto ISO (`2031-03-04`, `08:15:30`, `2031-03-04T08:15:30`, sin zona), sea
 * cual sea el idioma de la planilla y el formato con que se muestra.
 */
import type {
  ConnectorField,
  ConnectorLog,
  ConnectorNetwork,
  FieldValues,
  NetworkTarget,
  WriteAccess,
} from "@mixto/connectors";

/** Una celda: su texto, o `null` si está vacía. */
export type Cell = string | null;

/** Lo que se lee de una hoja: sus filas (cada una puede ser más corta o más larga que otra). */
export interface Grid {
  readonly rows: Cell[][];
  /** Lo que pesó la respuesta, en bytes. */
  readonly bytes: number;
}

/** Qué leer: la planilla, la hoja y, si se pidió, un rango dentro de ella. */
export interface GridTarget {
  /** La planilla, ya reducida a su identificador. */
  readonly spreadsheet: string;
  readonly sheet: string;
  /** El rango dentro de la hoja, o `null` para toda la hoja. */
  readonly range: string | null;
}

/** La conexión ya abierta contra un proveedor. No guarda nada fuera de su memoria. */
export interface ProviderSession {
  /** A qué servidores va a llamar: la puerta a la red revisa cada destino antes de la prueba. */
  readonly targets: readonly NetworkTarget[];
  /** Se identifica ante el proveedor. Falla con `authentication` si la credencial no sirve. */
  authenticate(signal: AbortSignal): Promise<void>;
  /** Comprueba que la credencial puede leer una planilla. */
  checkRead(spreadsheet: string, signal: AbortSignal): Promise<void>;
  /**
   * Averigua si la cuenta puede editar alguna planilla. Es solo para la prueba de conexión: pide su
   * propio permiso, también de solo lectura, que la carga y la lectura nunca piden, y habla con un
   * servidor que `targets` no nombra (si no responde, la prueba sigue). Revisa `spreadsheet` (la
   * planilla de prueba, si hay) y todas las que la cuenta ve, hasta `maxFiles`:
   * - alguna se puede editar: `detected`;
   * - se vieron todas y ninguna: `not_detected`;
   * - la cuenta no ve ninguna planilla: `unknown`, sin motivo que dar (no se miró nada);
   * - cualquier otra cosa (no se concedió el permiso, no respondió, hay más que el tope): lanza
   *   `SourceError`, y quien llama lo toma como `unknown` con ese motivo.
   * Del listado no sale ningún nombre, identificador ni dirección.
   */
  checkWrite(options: {
    readonly spreadsheet: string | null;
    readonly maxFiles: number;
    readonly signal: AbortSignal;
  }): Promise<WriteAccess>;
  /**
   * Lee la hoja entera de una vez: lo que entrega son los valores de una sola lectura, aunque
   * para saber cuáles son fechas el adaptador haga más pedidos (las celdas de las columnas con
   * números, con su valor y su formato, ADR 0128) y compruebe celda por celda que traen los
   * mismos valores: ningún valor sale con el formato de otro. Si lo leído pasa de `maxBytes`
   * (todos los pedidos suman), falla con `limit_exceeded`: nunca entrega la hoja cortada.
   */
  readGrid(
    target: GridTarget,
    options: { readonly maxBytes: number | undefined; readonly signal: AbortSignal },
  ): Promise<Grid>;
}

export interface SheetsProvider {
  /** Cómo se nombra en el campo `provider` de la conexión. */
  readonly id: string;
  /** Los campos de la conexión que son de este proveedor, todos con `visibleWhen` por su `id`. */
  readonly fields: readonly ConnectorField[];
  /** De lo que escribió la persona (una dirección o un identificador) a la planilla. */
  spreadsheetOf(text: string): string;
  /** Revisa lo que se pidió leer, sin tocar la red. Lanza `configuration` si no sirve. */
  targetOf(options: {
    readonly spreadsheet: string;
    readonly sheet: string;
    readonly range: string;
  }): GridTarget;
  /** Lee los datos de la conexión y arma la sesión. Lanza `configuration` si no sirven. */
  /** `log` es el registro del contexto: sin él (una prueba sin contexto) lo que se anota se omite. */
  open(config: FieldValues, network: ConnectorNetwork, log?: ConnectorLog): ProviderSession;
}

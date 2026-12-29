/**
 * Lo que entrega quien prueba un conector: el conector y cómo levantar su fuente de prueba. La
 * suite no sabe de qué fuente se trata. Le pide a la fuente de prueba que cargue los datos de la
 * suite (`fixture.ts`), y después todo lo hace a través del conector, como lo haría el motor.
 *
 * Un conector de la familia `sql` recibe consultas que la suite arma con su dialecto. Son pocas
 * formas, y una fuente de prueba que no es una base de verdad tiene que entenderlas todas:
 *
 * - `select * from <tabla>`
 * - `select * from <tabla> where <columna> = <valor>`: el valor es la marca del parámetro (sola
 *   o con su tipo, `CAST(<marca> AS <tipo>)`, si el dialecto declara `parameterTypes`), lo que
 *   escribe `literal` en un dialecto sin parámetros, o un texto entre comillas simples escrito
 *   con el `stringEscape` del dialecto.
 * - `select * from <tabla> where <valor> < <valor>`: dos parámetros sin columna al lado.
 * - dos de esas sentencias seguidas, sin punto y coma: tiene que ser un error, salvo que el
 *   dialecto diga que no hace falta.
 * - una consulta mal escrita y, si declara sesión de solo lectura, un `delete`.
 *
 * Un conector de las familias `tabular` y `api` recibe las lecturas que su fuente de prueba dice
 * que corresponden a cada tabla.
 */
import type { AnyConnector, ConnectorNetwork, ReadRequest } from "../connector";
import type { FieldValues } from "../fields";
import type { CommonType } from "../values";
import type { ConformanceFixture, FixtureTableKey } from "./fixture";

/** Lo guardado por una versión anterior del conector, tal como esa versión lo escribía. */
export interface StoredExample {
  readonly config: Readonly<Record<string, unknown>>;
  /**
   * Las opciones de un recurso, para las familias `tabular` y `api`. Obligatorias si algún paso
   * desde esa versión las convierte (`upgrades[n].resource`).
   */
  readonly resource?: Readonly<Record<string, unknown>>;
}

/** Cómo leer una tabla de la suite con un conector de las familias `tabular` o `api`. */
export type FixtureRead = Omit<ReadRequest, "limits">;

/** Algo que tarda: sirve para comprobar que cancelar corta a tiempo. */
export type SlowRequest = { readonly sql: string } | { readonly read: FixtureRead };

/** La fuente de prueba ya levantada, con los datos de la suite cargados. */
export interface ConformanceSource {
  /** La puerta a la red que lleva hasta la fuente de prueba. */
  readonly network: ConnectorNetwork;
  /** Una cuenta que puede leer todo lo que se cargó. */
  readonly config: FieldValues;
  /**
   * Los mismos datos, con una credencial que la fuente rechaza. Solo puede faltar si el
   * conector no tiene campos secretos: sin credencial no hay una equivocada.
   */
  readonly wrongCredential?: FieldValues;
  /**
   * Datos que apuntan a un servidor donde no atiende nadie. Solo puede faltar si el conector no
   * declara `outbound_network`: sin red no hay un servidor al que no se llegue.
   */
  readonly unreachable?: FieldValues;
  /** Una cuenta que entra pero no puede leer. Falta solo si la fuente no tiene permisos. */
  readonly noReadPermission?: FieldValues;
  /**
   * Una cuenta que puede escribir. Con ella se comprueba que la prueba de conexión lo advierte;
   * que lee, o que se rechaza si el conector declara `requiresReadOnlyCredential`; y, si declara
   * `read_only_session`, que la sesión igual no escribe.
   */
  readonly writer?: FieldValues;
  /**
   * Una cuenta que puede escribir solo en una parte de lo cargado, y no en lo primero que la
   * fuente lista (por ejemplo, en una sola tabla que no es la primera). Con ella se comprueba que
   * la prueba de conexión no dice `not_detected` después de mirar solo una parte. Falta solo si
   * la fuente no da permisos por recurso.
   */
  readonly partialWriter?: FieldValues;
  /**
   * Dónde quedó cada tabla de la suite: su ruta, como la da el catálogo. `undefined` si no se
   * pudo crear (solo vale para las de nombres raros, con `hostileNamesUnsupported`).
   */
  path(table: FixtureTableKey): readonly string[] | undefined;
  /**
   * Dónde quedó la tabla de las fórmulas (`fixture.formulas`). Obligatoria si el dialecto declara
   * `formulas`: sin ella no hay con qué comprobar sus plantillas.
   */
  formulasPath?(): readonly string[];
  /**
   * Familias `tabular` y `api`: cómo pedir cada tabla de la suite. Si el manifiesto declara
   * `resource.upload`, al menos una de las dos que la suite lee (`types` y `long`) llega como
   * archivo subido (`upload`): un conector que declara subidas las prueba (ADR 0100).
   */
  read?(table: FixtureTableKey): FixtureRead;
  /**
   * Familias `tabular` y `api`: una lectura de algo que no existe, que la fuente tiene que
   * rechazar como `configuration`. Lo que se pide lleva la marca que entrega la suite (en la
   * ruta, en el nombre, donde la fuente lo reciba), para buscarla después en el mensaje fijo del
   * error. Es obligatoria cuando las lecturas no traen `resource`: con un recurso del catálogo,
   * la suite arma sola la ruta que no existe.
   */
  missingRead?(marker: string): FixtureRead;
  /** Por qué la fuente no admite los nombres raros, si no se crearon. Queda en el informe. */
  readonly hostileNamesUnsupported?: string;
  /**
   * Una consulta o lectura que tarda varios segundos en entregarlo todo. Sin ella no se puede
   * comprobar que cancelar corta, y un conector que declara `cancel` no pasa.
   */
  readonly slow?: SlowRequest;
  /**
   * Cuántas consultas siguen corriendo en la fuente. Con ella, la suite comprueba además que
   * cancelar detiene el trabajo en la fuente, como promete la capacidad `cancel`.
   */
  activeWork?(): Promise<number>;
  /** Apaga la fuente y borra lo que se cargó. */
  stop(): Promise<void>;
}

export interface ConformanceHarness {
  /** El conector que se prueba. */
  readonly connector: AnyConnector;
  /** Levanta la fuente de prueba y le carga los datos de la suite. */
  start(fixture: ConformanceFixture): Promise<ConformanceSource>;
  /**
   * Un ejemplo de lo guardado por cada `settingsVersion` anterior a la actual, sin saltarse
   * ninguna. Sin él no se puede saber si la conversión funciona.
   */
  readonly storedExamples?: Readonly<Record<number, StoredExample>>;
  /** Tipos que la fuente no puede guardar tal cual. Sus columnas no se cargan ni se prueban. */
  readonly unsupportedTypes?: readonly CommonType[];
  /**
   * El primer y el último instante que guarda la fuente, si no llegan a los años 0001 y 9999. Los de la
   * tabla de las fórmulas que quedan fuera se cargan vacíos.
   */
  readonly instantRange?: readonly [first: string, last: string];
  /** Cuánto puede tardar en cortar un llamado cancelado. Por defecto, 5 segundos. */
  readonly abortWithinMs?: number;
  /** Cuánto puede tardar cada comprobación. Por defecto, 60 segundos. */
  readonly checkTimeoutMs?: number;
}

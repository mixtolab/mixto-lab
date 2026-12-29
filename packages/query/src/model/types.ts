/**
 * Lo que el motor de un modelo necesita de quien lo llama (ADR 0237). El motor no abre
 * conexiones ni lee la base de configuración: recibe cada dataset ya resuelto y una función que
 * corre una sentencia en su fuente.
 */
import type { Row, SqlDialect } from "@mixto/connectors";
import type {
  AccessDecision,
  AccessSubject,
  DataAccessPolicy,
  DatasetColumn,
  DatasetDefinition,
  DatasetSummaryOf,
} from "@mixto/core";
import type { DataModel } from "@mixto/core/data-model";
import type { CompiledQuery } from "../compile";
import type { DateRange } from "../dates";
import type { ModelComparisonRule } from "./compared";

/** Un lugar donde se pueden leer las filas de un dataset (ADR 0272). */
export interface ModelPlace {
  /**
   * Cuál es: una conexión SQL, o el almacén de copias. Las tablas de una sentencia tienen que
   * compartirlo.
   */
  readonly location: string;
  /**
   * Es la copia guardada del dataset. Las copias están todas en un mismo lugar: si a una pregunta le
   * falta dónde responderse, la tabla que hay que guardar es una que no la tiene.
   */
  readonly saved: boolean;
  readonly dialect: SqlDialect;
  /**
   * La consulta que entrega sus filas ahí, con los valores fijos que el modelo da a sus parámetros,
   * armada con su primera marca en `firstParameter` (`compileQuery`). Dos tablas del modelo pueden
   * leer el mismo dataset con valores distintos: `table` dice para cuál se arma.
   */
  readonly compile: (firstParameter: number, table: string) => CompiledQuery;
}

/**
 * Un dataset que resume a una tabla del modelo y que puede responder en su lugar (ADR 0286). Quien
 * llama solo lo ofrece si está al día con el detalle en `place`: si salió de la misma copia del
 * detalle que la pregunta lee ahí. El motor decide si responde la sentencia.
 */
export interface ModelSummary {
  readonly datasetId: string;
  /** Lo que el resumen declara: qué agrupa y qué cuenta trae cada columna (ADR 0275, punto 7). */
  readonly summaryOf: DatasetSummaryOf;
  /** Sus columnas publicadas, con su tipo. */
  readonly columns: readonly DatasetColumn[];
  /** Su propia política: se usa solo si a quien pide no le quita nada. */
  readonly policy: DataAccessPolicy;
  /** Cuántas filas tiene su copia: entre dos que responden, se lee la más chica. */
  readonly rows: number;
  /** Dónde se lee. Es el mismo lugar que la copia del detalle de la que salió. */
  readonly place: ModelPlace;
}

/** Un dataset del modelo, en su versión publicada. */
export interface ModelDataset {
  readonly definition: Pick<DatasetDefinition, "columns" | "parameters">;
  /** La política del dataset, entera: el motor decide con ella y con quien pide. */
  readonly policy: DataAccessPolicy;
  /**
   * Quien pide no recibe ninguna fila, diga lo que diga la política: un dataset que lee de otros
   * se ve solo si se ven enteros todos sus orígenes (ADR 0275).
   */
  readonly closed?: boolean;
  /** Los resúmenes que pueden responder por él, al día con su copia (ADR 0286). */
  readonly summaries?: readonly ModelSummary[];
  /**
   * Dónde se puede leer hoy, primero lo que se prefiere: su copia guardada y su conexión. Una
   * pregunta se responde entera en un lugar que tengan todas sus tablas; si no hay ninguno, pide
   * copias (`needs_saved_copy`).
   */
  readonly places: readonly ModelPlace[];
}

export interface ModelStatement {
  readonly location: string;
  /** Los datasets que la sentencia lee, sin repetir: también el resumen que lee en lugar de un detalle. */
  readonly datasets: readonly string[];
  readonly query: CompiledQuery;
  /**
   * Las filas que la sentencia deja fuera por permisos, ya escritas en su texto. Quien ejecuta la
   * pasa como `appliedAccess` a `executeQuery`, para no entregar estimaciones de lo que no se ve.
   */
  readonly access: AccessDecision | null;
  /**
   * Alguno de los datasets que entran tiene política: el mensaje de error de la fuente no se
   * entrega ni se guarda (ADR 0032).
   */
  readonly governed: boolean;
}

export interface ModelStatementResult {
  readonly rows: readonly Row[];
  /** Vino cortado por algún límite. */
  readonly truncated: boolean;
}

export interface ModelEngineInput {
  readonly model: DataModel;
  /** La pregunta sin revisar. */
  readonly question: unknown;
  /** Por `datasetId`. Uno que falte es un dataset que no está: lo que depende de él no sale. */
  readonly datasets: ReadonlyMap<string, ModelDataset>;
  /** Quien pide, como lo ve el contrato de acceso (ADR 0032). */
  readonly subject: AccessSubject;
  readonly workspace: {
    readonly currency: string | null;
    readonly locale: string;
    /** La zona y el primer día de la semana de un modelo que no dice los suyos. */
    readonly timezone: string;
    readonly weekStart: number;
  };
  /** Cuándo se pregunta: el mismo momento para toda la pregunta (`TODAY`). */
  readonly now: Date;
  /**
   * Una regla de comparación guardada en el espacio (ADR 0162), leída para el rango que se compara, o `null`
   * si no hay ninguna con ese nombre. Quien llama lee el calendario propio con los permisos de quien pide.
   */
  readonly comparisonRule: (name: string, range: DateRange) => Promise<ModelComparisonRule | null>;
  readonly run: (statement: ModelStatement) => Promise<ModelStatementResult>;
}

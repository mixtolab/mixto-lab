/**
 * El servicio S3 de los recorridos serverless (ADR 0107, ADR 0119). Sin sus variables, un recorrido
 * que lo necesita se salta, salvo que la corrida exija S3 (`MIXTO_TEST_REQUIRE_SERVICES=s3`): entonces
 * falla diciendo qué falta. La compuerta de pruebas exige S3 siempre, así que allí nunca se salta.
 */
import {
  checkService,
  missingServiceMessage,
  S3_TEST_VARIABLES,
} from "@mixto/platform/testing/services";

const s3 = checkService("s3", S3_TEST_VARIABLES);
const SIN_S3 = "Sin servicio S3 de pruebas no hay instalación serverless";

/** Lo mínimo que se usa de `test`: así sirve con el `test` ampliado de cada recorrido. */
interface ConSalto {
  (title: string, body: () => void): void;
  skip(condition: boolean, description: string): void;
}

/** Al principio de un archivo que necesita S3 en todos sus recorridos. */
export function exigirS3(test: ConSalto): void {
  if (s3.outcome === "ready") return;
  if (s3.outcome === "fail") {
    test("el servicio s3 se exige y no está", () => {
      throw new Error(missingServiceMessage(s3));
    });
  }
  test.skip(true, SIN_S3);
}

/** Dentro de un recorrido que necesita S3. */
export function exigirS3EnElRecorrido(test: Pick<ConSalto, "skip">): void {
  if (s3.outcome === "fail") throw new Error(missingServiceMessage(s3));
  test.skip(s3.outcome === "skip", SIN_S3);
}

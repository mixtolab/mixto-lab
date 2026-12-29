/**
 * The S3 service of the serverless walkthroughs (ADR 0107, ADR 0119). Without its variables, a
 * walkthrough that needs it is skipped, unless the run requires S3 (`MIXTO_TEST_REQUIRE_SERVICES=s3`):
 * then it fails saying what is missing. The test gate always requires S3, so there it is never
 * skipped.
 */
import {
  checkService,
  missingServiceMessage,
  S3_TEST_VARIABLES,
} from "@mixto/platform/testing/services";

const s3 = checkService("s3", S3_TEST_VARIABLES);
const SIN_S3 = "Sin servicio S3 de pruebas no hay instalación serverless";

/** The minimum used of `test`: that way it works with the extended `test` of each walkthrough. */
interface ConSalto {
  (title: string, body: () => void): void;
  skip(condition: boolean, description: string): void;
}

/** At the start of a file that needs S3 in all its walkthroughs. */
export function exigirS3(test: ConSalto): void {
  if (s3.outcome === "ready") return;
  if (s3.outcome === "fail") {
    test("el servicio s3 se exige y no está", () => {
      throw new Error(missingServiceMessage(s3));
    });
  }
  test.skip(true, SIN_S3);
}

/** Inside a walkthrough that needs S3. */
export function exigirS3EnElRecorrido(test: Pick<ConSalto, "skip">): void {
  if (s3.outcome === "fail") throw new Error(missingServiceMessage(s3));
  test.skip(s3.outcome === "skip", SIN_S3);
}

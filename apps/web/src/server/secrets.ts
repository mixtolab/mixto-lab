/**
 * The box that encrypts the secrets saved in the database, one per process. The keys come from the
 * configuration (`MASTER_KEY` and `MASTER_KEY_READ_ONLY`), which startup already validated.
 *
 * Whoever saves a secret seals it with a context that says what it is and whose, for example
 * `workspace/<id>/connection/<id>/password`, and gives the same on opening it.
 */
import { createSecretBox, type SecretBox, secretKeyringFrom } from "@mixto/core";
import { getConfig } from "./config";

export const STORED_SECRETS_PURPOSE = "stored-secrets";

let cached: SecretBox | undefined;

export function getSecretBox(): SecretBox {
  if (!cached) {
    const config = getConfig();
    cached = createSecretBox({
      keyring: secretKeyringFrom(config.MASTER_KEY, config.MASTER_KEY_READ_ONLY),
      purpose: STORED_SECRETS_PURPOSE,
    });
  }
  return cached;
}

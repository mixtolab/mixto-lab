/**
 * La caja que cifra los secretos guardados en la base, una por proceso. Las llaves salen de la
 * configuración (`MASTER_KEY` y `MASTER_KEY_READ_ONLY`), que el arranque ya validó.
 *
 * Quien guarda un secreto lo sella con un contexto que dice qué es y de quién, por ejemplo
 * `workspace/<id>/connection/<id>/password`, y da el mismo al abrirlo.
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

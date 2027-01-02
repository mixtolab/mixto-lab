/**
 * What to do when the encryption of a connection and that of its server do not match. It is here
 * because every database asks it with the same option and the same three choices: the connector
 * recognizes the failure, and the words are one. They name the option and the choice as the form
 * calls them, and the test compares them with the form of each connector.
 */
import type { SourceErrorHelp } from "./errors";

/** It was asked to encrypt and the server does not. It is so in most databases of one's own computer. */
export const NOT_ENCRYPTED_HELP: SourceErrorHelp = {
  text: {
    en: "The server does not encrypt. If it is on this computer or on a network you trust, open «Advanced options» and choose «Do not encrypt» in «Encryption». If it is not, turn encryption on in the server.",
    es: "El servidor no cifra. Si está en este equipo o en una red en la que confías, abre «Opciones avanzadas» y elige «No cifrar» en «Cifrado de la conexión». Si no, actívale el cifrado al servidor.",
  },
};

/** It was asked not to encrypt and the server demands it. */
export const ENCRYPTION_REQUIRED_HELP: SourceErrorHelp = {
  text: {
    en: "The server only accepts encrypted connections. Open «Advanced options» and choose «Encrypt and verify the certificate» in «Encryption».",
    es: "El servidor solo acepta conexiones cifradas. Abre «Opciones avanzadas» y elige «Cifrar y verificar el certificado» en «Cifrado de la conexión».",
  },
};

/** It encrypts, and its certificate is of its own, has expired or names another server. */
export const UNVERIFIED_CERTIFICATE_HELP: SourceErrorHelp = {
  text: {
    en: "The server encrypts, but nobody vouches for its certificate, it has expired or it is for another name. Check that the server is written as in its certificate. If you trust the network between both, open «Advanced options» and choose «Encrypt without verifying» in «Encryption».",
    es: "El servidor cifra, pero nadie responde por su certificado, está vencido o es de otro nombre. Revisa que el servidor esté escrito como en su certificado. Si confías en la red entre ambos, abre «Opciones avanzadas» y elige «Cifrar sin verificar» en «Cifrado de la conexión».",
  },
};

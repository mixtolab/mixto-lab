/**
 * La política de contenido de la app en producción por https (ADR 0058), copiada de
 * `apps/web/src/server/security-headers.ts`: nadie importa la app, así que va como dato. Sin
 * nonce, como la de un archivo estático: aquí todo script y estilo es un archivo propio.
 */
export const APP_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'report-sample'",
  "style-src 'self' 'report-sample'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

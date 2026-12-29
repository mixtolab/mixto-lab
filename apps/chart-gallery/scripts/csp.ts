/**
 * The content policy of the app in production over https (ADR 0058), copied from
 * `apps/web/src/server/security-headers.ts`: nobody imports the app, so it goes as data. Without a
 * nonce, like that of a static file: here every script and style is a file of its own.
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

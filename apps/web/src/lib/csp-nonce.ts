/**
 * The content policy nonce of the open document (ADR 0058).
 *
 * What is added to the page after loading it (the theme on moving to another workspace, the SQL
 * editor styles) has to carry the nonce the document was loaded with, not that of the last request:
 * on navigating inside the app the document is not reloaded and its policy is still that of the
 * first response. The browser hides the `nonce` attribute of scripts, but the property keeps it.
 */
let cached: string | undefined;

export function documentNonce(): string | undefined {
  if (cached !== undefined || typeof document === "undefined") return cached;
  for (const script of Array.from(document.scripts)) {
    if (script.nonce) {
      cached = script.nonce;
      break;
    }
  }
  return cached;
}

/**
 * The nonce for what is painted: on the server, that of the request; in the browser, that of the
 * document. On hydrating both are the same.
 */
export function nonceForRender(fromServer: string | undefined): string | undefined {
  return documentNonce() ?? fromServer;
}

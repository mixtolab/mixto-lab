/**
 * El nonce de la política de contenido del documento abierto (ADR 0058).
 *
 * Lo que se agrega a la página después de cargarla (el tema al pasar a otro espacio, los estilos
 * del editor de SQL) tiene que llevar el nonce con que se cargó el documento, no el de la última
 * petición: al navegar dentro de la app el documento no se recarga y su política sigue siendo la
 * de la primera respuesta. El navegador esconde el atributo `nonce` de los scripts, pero la
 * propiedad lo conserva.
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
 * El nonce para lo que se pinta: en el servidor, el de la petición; en el navegador, el del
 * documento. Al hidratar los dos son el mismo.
 */
export function nonceForRender(fromServer: string | undefined): string | undefined {
  return documentNonce() ?? fromServer;
}

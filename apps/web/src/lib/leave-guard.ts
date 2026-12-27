/**
 * Saber si un clic en un enlace saca a la persona de la pantalla en que está, dentro de la misma
 * pestaña. Lo usa el editor para preguntar antes de perder cambios sin guardar: el aviso propio
 * del navegador solo salta al cerrar o recargar, no al cambiar de pantalla dentro de la app.
 */
export interface ClickInfo {
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export interface LinkInfo {
  href: string;
  /** El atributo `target` del enlace; vacío si no tiene. */
  target: string;
  /** El enlace descarga un archivo en vez de abrir una pantalla. */
  download: boolean;
}

export function leavesPage(click: ClickInfo, link: LinkInfo, currentHref: string): boolean {
  if (click.defaultPrevented || click.button !== 0) return false;
  // Con una tecla de estas el navegador abre otra pestaña o ventana: esta pantalla sigue.
  if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
  if (link.download || (link.target !== "" && link.target !== "_self")) return false;
  let to: URL;
  let from: URL;
  try {
    from = new URL(currentHref);
    to = new URL(link.href, from);
  } catch {
    return false;
  }
  // Salir a otro sitio recarga la página entera: de eso avisa el navegador.
  if (to.origin !== from.origin) return false;
  return to.pathname !== from.pathname || to.search !== from.search;
}

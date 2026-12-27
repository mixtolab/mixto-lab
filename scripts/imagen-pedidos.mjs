// Los pedidos HTTP de la prueba de la imagen (`deploy/server/image-connectors.test.mjs`) a la app
// que corre en el contenedor.
//
// Cada pedido va por una conexión nueva y la cierra al terminar (`connection: close`). Por qué: si
// la conexión se guarda para el pedido siguiente, el servidor de la app la cierra cuando pasa su
// plazo sin uso (5 s en Node), y entre dos pruebas puede pasar más que eso: la que copia la carpeta
// de la app desde la imagen es síncrona y, con la máquina cargada, tardó 6,4 s (control,
// 29-nov-2026). El cierre llega al cliente por el reenvío de puertos de Docker, que con carga lo
// pasa tarde, así que el pedido siguiente sale por una conexión que el servidor ya cerró y cae con
// «other side closed». Un POST no se puede repetir sin saber si llegó, así que no se reintenta: se
// evita que quede una conexión guardada que pueda estar cerrada.

/**
 * Un pedido a la app por una conexión que no se reusa. Devuelve el estado, el texto y el JSON si
 * el texto lo es.
 */
export async function pedir(url, opciones = {}) {
  const response = await fetch(url, {
    ...opciones,
    headers: { ...(opciones.headers ?? {}), connection: "close" },
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: response.status, text, json };
}
